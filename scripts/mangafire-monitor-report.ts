import { isMangaFireAdapterError } from '../services/mangaFireAdapterError';

type MonitorDiagnostic = {
  kind: 'adapter' | 'inconclusive';
  sourceVerified: boolean;
  stage: string;
  message: string;
};

/** Only an explicit compatibility failure on an independently working source may alert. */
export function classifyMonitorFailure(
  error: unknown,
  stage: string,
  sourceVerified: boolean
): MonitorDiagnostic {
  const message = (error instanceof Error ? error.message : String(error))
    .replace(/https?:\/\/\S+/g, '[URL]')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 1000);
  return {
    kind:
      sourceVerified && isMangaFireAdapterError(error)
        ? 'adapter'
        : 'inconclusive',
    sourceVerified,
    stage,
    message,
  };
}

export function createDiscordAlert(
  diagnostic: unknown,
  runUrl: string,
  branch: string,
  trigger: string
) {
  const result = diagnostic as Partial<MonitorDiagnostic> | null;
  if (
    !result ||
    result.kind !== 'adapter' ||
    result.sourceVerified !== true ||
    typeof result.stage !== 'string' ||
    typeof result.message !== 'string'
  ) {
    throw new Error('No confirmed MangaNess adapter failure to notify.');
  }
  if (new URL(runUrl).protocol !== 'https:')
    throw new Error('An HTTPS run link is required.');
  const icon =
    'https://raw.githubusercontent.com/IIRoan/manganess/main/assets/images/icon.png';
  return {
    username: 'MangaNess Monitor',
    avatar_url: icon,
    content: '⚠️ MangaNess’s MangaFire reading integration needs attention.',
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: 'MangaNess reader compatibility check failed',
        url: runUrl,
        description:
          'MangaFire’s own catalogue loaded, but MangaNess’s reader adapter failed. This is an integration alert, not a MangaFire uptime alert.',
        color: 0xe67e22,
        fields: [
          {
            name: 'Branch',
            value: branch.slice(0, 100) || 'Unknown',
            inline: true,
          },
          {
            name: 'Run',
            value:
              trigger === 'schedule' ? 'Scheduled · every 12 hours' : 'Manual',
            inline: true,
          },
          {
            name: 'Failed reader stage',
            value: result.stage.slice(0, 160) || 'Unreported',
          },
          {
            name: 'Details',
            value:
              result.message
                .replace(/https?:\/\/\S+/g, '[URL]')
                .slice(0, 800) || 'See the adapter logs.',
          },
          { name: 'Investigate', value: `[Open workflow logs](${runUrl})` },
        ],
        footer: {
          text: 'MangaNess · Reader compatibility monitor',
          icon_url: icon,
        },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

// This file is also the dependency-free formatter used by the isolated notification job.
if (require.main === module) {
  const payload = createDiscordAlert(
    JSON.parse(process.env.DIAGNOSTIC || 'null') as unknown,
    process.env.RUN_URL || '',
    process.env.BRANCH || '',
    process.env.TRIGGER || ''
  );
  console.log(JSON.stringify(payload));
}
