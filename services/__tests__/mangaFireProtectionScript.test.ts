import { TextDecoder, TextEncoder } from 'util';
import {
  buildVrfScript,
  VRF_PROTECTION_HELPERS_JS,
} from '../mangaFireVrfBridge';

jest.mock('@/utils/logger', () => ({
  logger: () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }),
}));

type Config = {
  url: string;
  params: Record<string, unknown>;
  responseType?: string;
  headers?: Record<string, string>;
};
type Response = {
  status: number;
  data: unknown;
  config: Config;
  headers?: Record<string, string>;
};

function createV2Module(
  status = 200,
  body: unknown = { data: [{ id: 'ro8ro' }] }
) {
  const respond = jest
    .fn<Omit<Response, 'config'>, [string, Config]>()
    .mockImplementation(() => ({ status, data: body }));
  let sign: (config: Config) => Promise<Config>;
  let decode: (response: Response) => Promise<Response>;
  const client = {
    getUri: (config: Config) => `/api/v2${config.url}`,
    interceptors: {
      request: {
        use: (fn: typeof sign) => {
          sign = fn;
        },
      },
      response: {
        use: (fn: typeof decode) => {
          decode = fn;
        },
      },
    },
    get: jest.fn(
      async (path: string, options: { params: Record<string, unknown> }) => {
        const config = await sign({ url: path, params: options.params });
        return decode({ ...respond(path, config), config });
      }
    ),
  };
  const module = {
    axios: { create: jest.fn(() => client) },
    _signRequest: jest.fn(
      async (
        config: Config,
        getUri: (config: Config) => string
      ): Promise<Config> => {
        expect(getUri(config)).toBe(`/api/v2${config.url}`);
        return {
          ...config,
          params: { ...config.params, vrf: 'signed-v2-token' },
          responseType: 'arraybuffer',
        };
      }
    ),
    _readProtectedBody: jest.fn(async (response: Response) => response),
  };
  return { module, client, respond };
}

function runHelpers(window: object, fetch = jest.fn(), document?: object) {
  return new Function(
    'window',
    'ArrayBuffer',
    'TextDecoder',
    'URLSearchParams',
    'fetch',
    'document',
    `
    ${VRF_PROTECTION_HELPERS_JS}
    return { isProtectionReady: isProtectionReady, fetchProtectedJson: fetchProtectedJson };
  `
  )(window, ArrayBuffer, TextDecoder, URLSearchParams, fetch, document) as {
    isProtectionReady: () => boolean;
    fetchProtectedJson: (
      path: string,
      params: object,
      request: object
    ) => Promise<{
      status: number;
      data: unknown;
      apiVersion: number;
      vrfAttached: boolean;
      adapterFailure?: boolean;
      adapterAttempts?: number;
      retryAfter?: string;
    }>;
  };
}

describe('MangaFire injected protection script', () => {
  it('signals readiness with the current signing interface under any build name', () => {
    const { module } = createV2Module();
    const postMessage = jest.fn();
    const window = {
      renamedBuild: module,
      ReactNativeWebView: { postMessage },
    };
    new Function('window', 'document', 'setTimeout', buildVrfScript())(
      window,
      { title: 'MangaFire', documentElement: null },
      jest.fn()
    );
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({ type: 'ready', discovery: 'renamedBuild' })
    );
  });

  it('discovers a module-private build through its minified ES exports', async () => {
    const { module } = createV2Module();
    const source =
      'n._readProtectedError=Ur,n._readProtectedBody=Vr,n._signRequest=R$,x=1;' +
      'var ir=rr(_t);n.axios=ir,n.axios.Axios=$n;' +
      'export{R$ as a,ir as c,Ur as i,Yr as n,Vr as r};';
    const url = 'https://cdn.example/polyfill.js';
    const exportsByLetter = {
      a: module._signRequest,
      c: module.axios,
      i: jest.fn(),
      r: module._readProtectedBody,
    };
    const window: Record<string, unknown> = {};
    const appendChild = jest.fn((script: { textContent: string }) => {
      expect(script.textContent).toContain(`from "${url}"`);
      new Function(
        'window',
        'm',
        script.textContent.replace(/^import.*?;/, '')
      )(window, exportsByLetter);
    });
    const document = {
      querySelectorAll: () => [
        { href: 'https://cdn.example/vendor.js' },
        { href: url },
        { src: url },
      ],
      createElement: () => ({}),
      head: { appendChild },
    };
    const fetch = jest.fn(async (target: string) => ({
      ok: true,
      text: async () => (target === url ? source : 'export{q as t};'),
    }));
    const helpers = runHelpers(window, fetch, document);

    expect(helpers.isProtectionReady()).toBe(false);
    expect(helpers.isProtectionReady()).toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(helpers.isProtectionReady()).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(appendChild).toHaveBeenCalledTimes(1);

    const result = await helpers.fetchProtectedJson(
      '/top-titles',
      { type: 'trending' },
      { path: '/titles/top', params: { type: 'popular' } }
    );
    expect(module._signRequest).toHaveBeenCalled();
    expect(result.status).toBe(200);
  });

  it('signs and decodes v2 requests using the same client and URI serializer', async () => {
    const { module, client } = createV2Module(
      200,
      new TextEncoder().encode('encrypted').buffer
    );
    module._readProtectedBody.mockImplementation(async (response) => ({
      ...response,
      data: { data: [{ id: 'ro8ro' }] },
    }));
    const helpers = runHelpers({ anotherBuild: module });
    expect(helpers.isProtectionReady()).toBe(true);
    const result = await helpers.fetchProtectedJson(
      '/top-titles',
      { type: 'trending' },
      {
        path: '/titles/top',
        params: { type: 'popular', limit: 30 },
      }
    );
    expect(module.axios.create).toHaveBeenCalledWith(
      expect.objectContaining({ baseURL: '/api/v2', withCredentials: true })
    );
    expect(client.get).toHaveBeenCalledWith(
      '/titles/top',
      expect.objectContaining({ params: { type: 'popular', limit: 30 } })
    );
    expect(module._signRequest).toHaveBeenCalledTimes(1);
    expect(module._readProtectedBody).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      status: 200,
      apiVersion: 2,
      vrfAttached: true,
      data: { data: [{ id: 'ro8ro' }] },
    });
  });

  it.each([
    [
      '<html><title>Just a moment...</title></html>',
      '<html><title>Just a moment...</title></html>',
    ],
    ['{"message":"Invalid token."}', { message: 'Invalid token.' }],
  ])(
    'preserves HTTP 403 bodies for challenge detection: %s',
    async (text, expected) => {
      const bytes = new TextEncoder().encode(text).buffer;
      const { module } = createV2Module(403, bytes);
      const result = await runHelpers({ current: module }).fetchProtectedJson(
        '/titles',
        {},
        { path: '/titles', params: {} }
      );
      expect(result).toMatchObject({ status: 403, data: expected });
      expect(module._readProtectedBody).not.toHaveBeenCalled();
    }
  );

  it('resolves genre shortcuts against v2 taxonomy IDs before searching', async () => {
    const { module, client } = createV2Module();
    client.get.mockResolvedValueOnce({
      status: 200,
      data: {
        data: {
          genres: [{ id: 1, name: 'Action' }],
          themes: [{ id: 9, name: 'School' }],
        },
      },
      config: { url: '/filter-options', params: {} },
    });
    const params = { genres: ['action', 'school'], limit: 30 };
    await runHelpers({ current: module }).fetchProtectedJson(
      '/titles',
      params,
      { path: '/titles', params }
    );
    expect(client.get).toHaveBeenLastCalledWith(
      '/titles',
      expect.objectContaining({
        params: { genres_in: [1], theme_ids: [9], limit: 30 },
      })
    );
    expect(params.genres).toEqual(['action', 'school']);
  });

  it('continues discovering the legacy interface', () => {
    expect(
      runHelpers({
        oldBuild: { getProtectionToken: jest.fn() },
      }).isProtectionReady()
    ).toBe(true);
  });

  it('discovers nested namespaces and supported aliases without invoking unrelated getters', () => {
    const { module } = createV2Module();
    const nested = {
      default: {
        signRequest: module._signRequest,
        readProtectedBody: module._readProtectedBody,
        axios: module.axios,
      },
    };
    const throwing = Object.defineProperty({}, '_signRequest', {
      get() {
        throw new Error('blocked');
      },
    });
    const getter = jest.fn(() => {
      throw new Error('must not run');
    });
    const wrapper = Object.defineProperty({ nested }, 'unrelated', {
      get: getter,
    });
    const window = { throwing, wrapper };
    expect(runHelpers(window).isProtectionReady()).toBe(true);
    expect(getter).not.toHaveBeenCalled();
  });

  it('prefers the current complete interface over stale legacy globals', async () => {
    const token = jest.fn();
    const { module, client } = createV2Module();
    await runHelpers({
      old: { getProtectionToken: token },
      current: module,
    }).fetchProtectedJson('/titles', {}, { path: '/titles', params: {} });
    expect(client.get).toHaveBeenCalledTimes(1);
    expect(token).not.toHaveBeenCalled();
  });

  it('accepts already-decoded JSON without applying a binary decoder', async () => {
    const { module } = createV2Module(200, '{"data":[]}');
    const result = await runHelpers({ module }).fetchProtectedJson(
      '/titles',
      {},
      { path: '/titles', params: {} }
    );
    expect(result.data).toEqual({ data: [] });
    expect(module._readProtectedBody).not.toHaveBeenCalled();
  });

  it('re-signs once after token expiry and preserves caller parameters', async () => {
    const { module, respond } = createV2Module();
    const readError = jest.fn();
    respond.mockReturnValueOnce({
      status: 403,
      data: { code: 'token_expired' },
    });
    const params = { keyword: 'Test', types: ['manga'] };
    const result = await runHelpers({
      current: { ...module, _readProtectedError: readError },
    }).fetchProtectedJson('/titles', params, { path: '/titles', params });
    expect(result.status).toBe(200);
    expect(result.adapterAttempts).toBe(2);
    expect(module._signRequest).toHaveBeenCalledTimes(2);
    expect(module._signRequest.mock.calls[1]?.[0].params).toEqual(params);
    expect(readError).toHaveBeenCalledTimes(1);
    expect(params).toEqual({ keyword: 'Test', types: ['manga'] });
  });

  it('rediscovers a replacement module when signing fails mid-session', async () => {
    const first = createV2Module();
    const replacement = createV2Module();
    const window = { build: first.module };
    first.module._signRequest.mockImplementationOnce(async () => {
      window.build = replacement.module;
      throw new Error('old build gone');
    });
    const result = await runHelpers(window).fetchProtectedJson(
      '/titles',
      {},
      { path: '/titles', params: {} }
    );
    expect(result.status).toBe(200);
    expect(replacement.module._signRequest).toHaveBeenCalledTimes(1);
    expect(result.adapterAttempts).toBe(2);
  });

  it('remembers a working collection route until the site build changes', async () => {
    const { module, respond, client } = createV2Module();
    respond.mockImplementation((path) =>
      path === '/titles/top'
        ? { status: 404, data: { message: 'Route not found' } }
        : { status: 200, data: { data: [] } }
    );
    const window = { module, __build: 'first' };
    const helpers = runHelpers(window);
    const read = () =>
      helpers.fetchProtectedJson(
        '/top-titles',
        { type: 'trending', limit: 5 },
        {
          path: '/titles/top',
          params: { type: 'popular', limit: 5 },
        }
      );
    await expect(read()).resolves.toMatchObject({
      status: 200,
      adapterAttempts: 2,
    });
    client.get.mockClear();
    await expect(read()).resolves.toMatchObject({
      status: 200,
      adapterAttempts: 1,
    });
    expect(client.get.mock.calls[0]?.[0]).toBe('/titles');
    window.__build = 'next';
    await expect(read()).resolves.toMatchObject({
      status: 200,
      adapterAttempts: 2,
    });
  });

  it.each([
    [404, { message: 'Not found' }, '/titles/missing'],
    [404, { message: 'Not found' }, '/chapters/missing'],
    [403, { message: 'Access denied' }, '/titles'],
    [403, '<title>Just a moment...</title>', '/titles'],
    [200, '<title>JUST A MOMENT...</title>', '/titles'],
    [429, { message: 'Slow down' }, '/titles'],
    [522, '<title>Connection timed out</title>', '/titles'],
  ])(
    'does not change adapter for terminal HTTP %s on %s',
    async (status, data, path) => {
      const first = createV2Module(status, data);
      const other = createV2Module();
      const result = await runHelpers({
        first: first.module,
        other: other.module,
      }).fetchProtectedJson(path, {}, { path, params: {} });
      expect(result.status).toBe(status);
      expect(first.client.get).toHaveBeenCalledTimes(1);
      expect(other.client.get).not.toHaveBeenCalled();
      expect(result.adapterFailure).not.toBe(true);
    }
  );

  it('propagates Retry-After and leaves network failures to the existing retry policy', async () => {
    const { module, respond, client } = createV2Module();
    respond.mockReturnValue({
      status: 429,
      data: {},
      headers: { 'retry-after': '120' },
    });
    const helpers = runHelpers({ module });
    await expect(
      helpers.fetchProtectedJson('/titles', {}, { path: '/titles', params: {} })
    ).resolves.toMatchObject({ status: 429, retryAfter: '120' });
    client.get.mockRejectedValueOnce(new Error('Network error'));
    await expect(
      helpers.fetchProtectedJson('/titles', {}, { path: '/titles', params: {} })
    ).rejects.toThrow('Network error');
    expect(client.get).toHaveBeenCalledTimes(2);
  });

  it('exhausts at most four attempts even when many plausible modules reject tokens', async () => {
    const modules = Array.from({ length: 8 }, () =>
      createV2Module(403, { code: 'invalid_token' })
    );
    const window = Object.fromEntries(
      modules.map((value, i) => ['build' + i, value.module])
    );
    const result = await runHelpers(window).fetchProtectedJson(
      '/titles',
      {},
      { path: '/titles', params: {} }
    );
    expect(result.adapterFailure).toBe(true);
    expect(
      modules.reduce(
        (sum, value) => sum + value.client.get.mock.calls.length,
        0
      )
    ).toBe(4);
  });

  it('preserves legacy auth parameter names and headers instead of renaming them vrf', async () => {
    const fetch = jest.fn().mockResolvedValue({
      status: 200,
      text: async () => '{"items":[]}',
      headers: { get: () => null },
    });
    const extendClient = (client: {
      interceptors: {
        request: {
          use: (
            fn: (
              config: Config & { headers: Record<string, string> }
            ) => unknown
          ) => void;
        };
      };
    }) => {
      client.interceptors.request.use((config) => ({
        ...config,
        params: { ...config.params, sig: 'different-query-token' },
        headers: { 'X-Auth': 'different-header-token' },
      }));
    };
    const result = await runHelpers(
      { legacy: { extendClient } },
      fetch
    ).fetchProtectedJson(
      '/titles',
      { keyword: 'Test' },
      { path: '/titles', params: { keyword: 'Test' } }
    );
    expect(result.apiVersion).toBe(1);
    expect(fetch).toHaveBeenCalledWith(
      '/api/titles?keyword=Test&sig=different-query-token',
      expect.objectContaining({
        headers: expect.objectContaining({
          'X-Auth': 'different-header-token',
        }),
      })
    );
  });

  it.each([
    'https://evil.test/titles',
    '//evil.test/titles',
    '/titles/../secret',
    '/titles?token=secret',
    '/titles\\\\evil',
  ])('refuses unsafe API paths: %s', async (path) => {
    const { module, client } = createV2Module();
    await expect(
      runHelpers({ module }).fetchProtectedJson(path, {}, { path, params: {} })
    ).rejects.toThrow('same-origin');
    expect(client.get).not.toHaveBeenCalled();
  });

  it('tries another recognized candidate rather than accepting a malformed success', async () => {
    const first = createV2Module(200, { message: 'not a list' });
    const second = createV2Module();
    await expect(
      runHelpers({
        first: first.module,
        second: second.module,
      }).fetchProtectedJson('/titles', {}, { path: '/titles', params: {} })
    ).resolves.toMatchObject({ status: 200, adapterAttempts: 2 });
    expect(second.client.get).toHaveBeenCalledTimes(1);
  });

  it('deduplicates successful taxonomy lookups across simultaneous genre reads', async () => {
    const { module, respond } = createV2Module();
    respond.mockImplementation((path) => ({
      status: 200,
      data:
        path === '/filter-options'
          ? { data: { genres: [{ id: 1, name: 'Action' }] } }
          : { data: [] },
    }));
    const helpers = runHelpers({ module });
    const read = () =>
      helpers.fetchProtectedJson(
        '/titles',
        { genres: ['action'] },
        { path: '/titles', params: { genres: ['action'] } }
      );
    await Promise.all([read(), read()]);
    expect(
      respond.mock.calls.filter((call) => call[0] === '/filter-options')
    ).toHaveLength(1);
    expect(
      respond.mock.calls.filter((call) => call[0] === '/titles')
    ).toHaveLength(2);
  });

  it('keeps just one bounded readiness timer when reinjected into the same document', async () => {
    jest.useFakeTimers();
    try {
      const window = { ReactNativeWebView: { postMessage: jest.fn() } };
      const run = () =>
        new Function(
          'window',
          'document',
          'setTimeout',
          'clearTimeout',
          buildVrfScript()
        )(
          window,
          { title: 'MangaFire', documentElement: null },
          setTimeout,
          clearTimeout
        );
      run();
      run();
      expect(jest.getTimerCount()).toBe(1);
      await jest.advanceTimersByTimeAsync(30000);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('never announces ready from a challenge page even if stale signing globals exist', () => {
    const { module } = createV2Module();
    const postMessage = jest.fn();
    new Function('window', 'document', 'setTimeout', buildVrfScript())(
      { module, ReactNativeWebView: { postMessage } },
      { title: 'Just a moment...', documentElement: null },
      jest.fn()
    );
    expect(
      postMessage.mock.calls.map((call) => JSON.parse(call[0]).type)
    ).toEqual(['challenge']);
  });

  it('bounds a hung upstream decoder by the shared request deadline', async () => {
    jest.useFakeTimers();
    try {
      const { module, client } = createV2Module(
        200,
        new TextEncoder().encode('encrypted').buffer
      );
      module._readProtectedBody.mockImplementation(() => new Promise(() => {}));
      const read = runHelpers({ module }).fetchProtectedJson(
        '/titles',
        {},
        { path: '/titles', params: {} }
      );
      const expectation = expect(read).rejects.toThrow('timed out');
      await jest.advanceTimersByTimeAsync(15000);
      await expectation;
      expect(client.get).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('supports a signer that mutates config without returning it', async () => {
    const { module } = createV2Module();
    module._signRequest.mockImplementationOnce(async (config) => {
      config.params.sig = 'mutated-signature';
      return undefined as unknown as Config;
    });
    await expect(
      runHelpers({ module }).fetchProtectedJson(
        '/titles',
        {},
        { path: '/titles', params: {} }
      )
    ).resolves.toMatchObject({ status: 200, vrfAttached: true });
  });

  it.each(['body', 'mutation'])(
    'supports a decoder returning JSON by %s',
    async (mode) => {
      const { module } = createV2Module(
        200,
        new TextEncoder().encode('encrypted').buffer
      );
      module._readProtectedBody.mockImplementationOnce(async (response) => {
        if (mode === 'body') return { data: [] } as unknown as Response;
        response.data = '{"data":[]}';
        return undefined as unknown as Response;
      });
      await expect(
        runHelpers({ module }).fetchProtectedJson(
          '/titles',
          {},
          { path: '/titles', params: {} }
        )
      ).resolves.toMatchObject({ status: 200, data: { data: [] } });
    }
  );

  it('does not mistake ordinary request headers for a signing token', async () => {
    const { module } = createV2Module();
    module._signRequest.mockImplementationOnce(async (config) => ({
      ...config,
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
    }));
    await expect(
      runHelpers({ module }).fetchProtectedJson(
        '/titles',
        {},
        { path: '/titles', params: {} }
      )
    ).resolves.toMatchObject({ status: 200, vrfAttached: false });
  });

  it('retries taxonomy lookup after a hung lookup expires', async () => {
    jest.useFakeTimers();
    try {
      const { module, respond } = createV2Module();
      module._signRequest.mockImplementationOnce(() => new Promise(() => {}));
      respond.mockImplementation((path) => ({
        status: 200,
        data:
          path === '/filter-options'
            ? { data: { genres: [{ id: 1, name: 'Action' }] } }
            : { data: [] },
      }));
      const helpers = runHelpers({ module });
      const read = () =>
        helpers.fetchProtectedJson(
          '/titles',
          { genres: ['action'] },
          { path: '/titles', params: { genres: ['action'] } }
        );
      const failed = expect(read()).rejects.toThrow('timed out');
      await jest.advanceTimersByTimeAsync(15000);
      await failed;
      await expect(read()).resolves.toMatchObject({ status: 200 });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not mark unrelated or incomplete modules ready', () => {
    expect(
      runHelpers({ notReady: { _signRequest: jest.fn() } }).isProtectionReady()
    ).toBe(false);
  });
});
