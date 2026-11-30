import { MangaFireAdapterError } from '../../services/mangaFireAdapterError';
import { normalizeMangaFireV2Response } from '../../services/mangaFireV2Compat';
import {
  classifyMonitorFailure,
  createDiscordAlert,
} from '../mangafire-monitor-report';

const runUrl = 'https://github.com/IIRoan/manganess/actions/runs/123';
const adapterFailure = () =>
  classifyMonitorFailure(
    new MangaFireAdapterError('missing page URL'),
    '/chapters/sample',
    true
  );

describe('reader monitor alert policy', () => {
  it.each([
    'Homepage HTTP 403',
    'HTTP 429',
    'HTTP 500',
    'net::ERR_CONNECTION_REFUSED',
    'Timeout 30000ms exceeded',
  ])(
    '%s is inconclusive, even if the catalogue previously loaded',
    (message) => {
      const result = classifyMonitorFailure(
        new Error(message),
        'reader request',
        true
      );
      expect(result.kind).toBe('inconclusive');
      expect(() =>
        createDiscordAlert(result, runUrl, 'main', 'schedule')
      ).toThrow('No confirmed');
    }
  );

  it('does not report compatibility failure without an independent working-source control', () => {
    const result = classifyMonitorFailure(
      new MangaFireAdapterError(),
      'protection module readiness',
      false
    );
    expect(result.kind).toBe('inconclusive');
    expect(() =>
      createDiscordAlert(result, runUrl, 'main', 'schedule')
    ).toThrow();
  });

  it('reports the production parser failing against a working source', () => {
    let failure: unknown;
    try {
      normalizeMangaFireV2Response('/chapters/sample', {
        data: { pages: [{}] },
      });
    } catch (error) {
      failure = error;
    }
    const result = classifyMonitorFailure(failure, 'chapter pages', true);
    expect(result.kind).toBe('adapter');
    expect(result.sourceVerified).toBe(true);
  });

  it('redacts signed URLs and flattens untrusted line breaks', () => {
    const result = classifyMonitorFailure(
      new Error('Failed https://cdn.example/page?token=private\nHTTP error'),
      'reader image',
      false
    );
    expect(result.message).toBe('Failed [URL] HTTP error');
    expect(result.message).not.toContain('private');
  });
});

describe('Discord reader alert design', () => {
  it('builds a branded, actionable embed about MangaNess rather than an upstream outage', () => {
    const payload = createDiscordAlert(
      adapterFailure(),
      runUrl,
      'main',
      'schedule'
    );
    expect(payload.username).toBe('MangaNess Monitor');
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    const embed = payload.embeds[0]!;
    expect(embed.title).toContain('MangaNess reader');
    expect(embed.description).toContain('not a MangaFire uptime alert');
    expect(embed.url).toBe(runUrl);
    expect(embed.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Branch', value: 'main' }),
        expect.objectContaining({
          name: 'Run',
          value: 'Scheduled · every 12 hours',
        }),
        expect.objectContaining({
          name: 'Failed reader stage',
          value: '/chapters/sample',
        }),
        expect.objectContaining({
          name: 'Investigate',
          value: expect.stringContaining(runUrl),
        }),
      ])
    );
    expect(new Date(embed.timestamp).toISOString()).toBe(embed.timestamp);
    expect(embed.color).toBeGreaterThanOrEqual(0);
    expect(embed.color).toBeLessThanOrEqual(0xffffff);
  });

  it('labels manual runs and stays within Discord field limits', () => {
    const payload = createDiscordAlert(
      {
        ...adapterFailure(),
        stage: 'x'.repeat(2000),
        message: 'x'.repeat(3000),
      },
      runUrl,
      'x'.repeat(2000),
      'workflow_dispatch'
    );
    expect(payload.embeds[0]!.fields.find((f) => f.name === 'Run')?.value).toBe(
      'Manual'
    );
    for (const field of payload.embeds[0]!.fields)
      expect(field.value.length).toBeLessThanOrEqual(1024);
  });

  it.each([null, {}, { kind: 'adapter', sourceVerified: false }])(
    'rejects absent or unverified diagnostics: %p',
    (diagnostic) => {
      expect(() =>
        createDiscordAlert(diagnostic, runUrl, 'main', 'schedule')
      ).toThrow();
    }
  );
});
