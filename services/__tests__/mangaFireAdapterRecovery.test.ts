import {
  mangaFireVrfBridge as bridge,
  MANGA_FIRE_ADAPTER_RECOVERY_COOLDOWN_MS,
  resetMangaFireVrfBridgeForTests,
} from '../mangaFireVrfBridge';
import { MANGA_FIRE_ADAPTER_ERROR } from '../mangaFireAdapterError';

jest.mock('@/utils/logger', () => ({
  logger: () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }),
}));

async function flush() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}
function id(script: string) {
  return JSON.parse(script.match(/var requestId = ("[^"]+");/)![1]!);
}
const valid = { data: [{ id: 'test', title: 'Test' }] };

function host() {
  const scripts: string[] = [];
  const reload = jest.fn();
  bridge.attachHost(
    (script) => {
      scripts.push(script);
    },
    { reload }
  );
  bridge.markReady();
  return {
    scripts,
    reload,
    reply(index: number, fields: object) {
      bridge.handleMessage(
        JSON.stringify({ type: 'api', id: id(scripts[index]!), ...fields })
      );
    },
    loaded() {
      bridge.reportHostEvent({ type: 'loadEnd' });
      bridge.handleMessage(JSON.stringify({ type: 'ready' }));
    },
  };
}

describe('MangaFire bounded adapter recovery', () => {
  beforeEach(() => resetMangaFireVrfBridgeForTests({ useTestToken: false }));
  afterEach(() => {
    resetMangaFireVrfBridgeForTests({ useTestToken: true });
    jest.useRealTimers();
  });

  it('coalesces simultaneous failures, ignores stale ready/results, and retries both reads', async () => {
    const h = host();
    const first = bridge.fetchJson('/titles');
    const second = bridge.fetchJson('/top-titles', { type: 'trending' });
    await flush();
    expect(h.scripts).toHaveLength(2);
    h.reply(0, {
      error: 'old signer failed',
      errorCode: MANGA_FIRE_ADAPTER_ERROR,
    });
    await flush();
    expect(h.reload).toHaveBeenCalledTimes(1);
    // The other in-flight request was rejected into the same repair; an old
    // ready callback must not run either request against the document being left.
    bridge.handleMessage(JSON.stringify({ type: 'ready' }));
    h.reply(1, { status: 200, apiVersion: 2, data: valid });
    await flush();
    expect(h.scripts).toHaveLength(2);
    h.loaded();
    await flush();
    expect(h.scripts).toHaveLength(4);
    h.reply(2, { status: 200, apiVersion: 2, data: valid });
    h.reply(3, { status: 200, apiVersion: 2, data: valid });
    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { data: { items: [{ hid: 'test' }] } },
      { data: { items: [{ hid: 'test' }] } },
    ]);
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it('does not cache malformed successes or repeatedly reload an unknown protocol', async () => {
    const h = host();
    const fetch = bridge.fetchJson('/titles');
    const expectation = expect(fetch).rejects.toMatchObject({
      code: MANGA_FIRE_ADAPTER_ERROR,
    });
    await flush();
    h.reply(0, {
      status: 200,
      apiVersion: 2,
      data: { message: 'maintenance' },
    });
    await flush();
    h.loaded();
    await flush();
    h.reply(1, {
      status: 200,
      apiVersion: 2,
      data: { message: 'still incompatible' },
    });
    await expectation;
    expect(h.reload).toHaveBeenCalledTimes(1);
    const subsequent = bridge.fetchJson('/titles');
    const nextExpectation = expect(subsequent).rejects.toMatchObject({
      code: MANGA_FIRE_ADAPTER_ERROR,
    });
    await flush();
    h.reply(2, { status: 200, apiVersion: 2, data: null });
    await nextExpectation;
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it('allows a later independent recovery after the cooldown, not on every successful read', async () => {
    jest.useFakeTimers();
    const h = host();
    const first = bridge.fetchJson('/titles');
    await flush();
    h.reply(0, { adapterFailure: true, status: 403 });
    await flush();
    h.loaded();
    await flush();
    h.reply(1, { status: 200, apiVersion: 2, data: valid });
    await first;
    jest.advanceTimersByTime(MANGA_FIRE_ADAPTER_RECOVERY_COOLDOWN_MS);
    const second = bridge.fetchJson('/titles');
    await flush();
    h.reply(2, { adapterFailure: true, status: 403 });
    await flush();
    expect(h.reload).toHaveBeenCalledTimes(2);
    h.loaded();
    await flush();
    h.reply(3, { status: 200, apiVersion: 2, data: valid });
    await expect(second).resolves.toMatchObject({ status: 200 });
  });

  it.each([404, 403, 429, 522])(
    'does not reload for terminal HTTP %s',
    async (status) => {
      const h = host();
      const fetch = bridge.fetchJson('/titles/missing');
      const expectation = expect(fetch).rejects.toMatchObject({
        response: { status },
      });
      await flush();
      h.reply(0, {
        status,
        apiVersion: 2,
        data: { message: 'Not available' },
        retryAfter: '120',
      });
      await expectation;
      expect(h.reload).not.toHaveBeenCalled();
      if (status === 429)
        await expect(fetch).rejects.toMatchObject({
          response: { headers: { 'retry-after': '120' } },
        });
    }
  );

  it('preserves a caller-accepted resource 404 without schema normalization', async () => {
    const h = host();
    const fetch = bridge.fetchJson(
      '/titles/missing',
      {},
      { validateStatus: (status) => status === 404 }
    );
    await flush();
    h.reply(0, { status: 404, apiVersion: 2, data: { message: 'Gone' } });
    await expect(fetch).resolves.toEqual({
      status: 404,
      data: { message: 'Gone' },
    });
    expect(h.reload).not.toHaveBeenCalled();
  });

  it('repeats requests that were lost when the WebView process died', async () => {
    const h = host();
    const fetch = bridge.fetchJson('/titles');
    await flush();
    expect(h.scripts).toHaveLength(1);

    bridge.reportHostEvent({ type: 'terminated' });
    await flush();
    h.loaded();
    await flush();
    expect(h.scripts).toHaveLength(2);
    h.reply(1, { status: 200, apiVersion: 2, data: valid });
    await expect(fetch).resolves.toMatchObject({ status: 200 });
    // The host component reloads a dead process itself.
    expect(h.reload).not.toHaveBeenCalled();
  });

  it('checks the site again after a load failure instead of failing forever', async () => {
    jest.useFakeTimers();
    const h = host();
    bridge.reportHostEvent({ type: 'error', description: 'no internet' });
    await expect(bridge.fetchJson('/titles')).rejects.toThrow('unreachable');
    expect(h.reload).not.toHaveBeenCalled();

    jest.advanceTimersByTime(15_000);
    const first = bridge.fetchJson('/titles');
    const second = bridge.fetchJson('/titles');
    await flush();
    expect(h.reload).toHaveBeenCalledTimes(1);
    h.loaded();
    await flush();
    h.reply(0, { status: 200, apiVersion: 2, data: valid });
    h.reply(1, { status: 200, apiVersion: 2, data: valid });
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
  });

  it('settles all callers when the host detaches during a repair', async () => {
    const h = host();
    const fetch = bridge.fetchJson('/titles');
    const expectation = expect(fetch).rejects.toThrow('detached');
    await flush();
    h.reply(0, { error: 'decode', errorCode: MANGA_FIRE_ADAPTER_ERROR });
    await flush();
    bridge.detachHost();
    await expectation;
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it('times out a repair without starting another reload loop', async () => {
    jest.useFakeTimers();
    const h = host();
    const fetch = bridge.fetchJson('/titles');
    const expectation = expect(fetch).rejects.toThrow('Timed out waiting');
    await flush();
    h.reply(0, { error: 'decode', errorCode: MANGA_FIRE_ADAPTER_ERROR });
    await flush();
    await jest.advanceTimersByTimeAsync(20000);
    await expectation;
    const later = bridge.fetchJson('/titles');
    const laterExpectation = expect(later).rejects.toThrow('Timed out waiting');
    await jest.advanceTimersByTimeAsync(20000);
    await laterExpectation;
    expect(h.reload).toHaveBeenCalledTimes(1);
  });
});
