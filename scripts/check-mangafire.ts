import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { MANGA_API_URL } from '../constants/Config';
import {
  MANGA_FIRE_ADAPTER_ERROR,
  MangaFireAdapterError,
  isMangaFireAdapterError,
} from '../services/mangaFireAdapterError';
import { classifyMonitorFailure } from './mangafire-monitor-report';
import { VRF_PROTECTION_HELPERS_JS } from '../services/mangaFireProtectionScript';
import {
  mapMangaFireV2Request,
  normalizeMangaFireV2Response,
} from '../services/mangaFireV2Compat';
import type {
  ApiChapterPage,
  ApiChapterSummary,
  ApiPaginated,
  ApiTitleDetails,
  ApiTitleSummary,
} from '../services/mangaFireApi';

type HostResult = {
  status: number;
  data: unknown;
  adapterFailure?: boolean;
  challenge?: boolean;
};
type SmokeWindow = Window & {
  __manganessSmoke: {
    fetch: (
      path: string,
      params: Record<string, unknown>,
      request: ReturnType<typeof mapMangaFireV2Request>
    ) => Promise<HostResult>;
  };
};

let stage = 'browser startup';
let sourceVerified = false;

async function main() {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  const browser = await chromium.launch({
    headless: process.env.PLAYWRIGHT_HEADLESS !== 'false',
    ...(executablePath ? { executablePath } : {}),
  });
  try {
    const page = await browser.newPage();
    await page.addInitScript(`(function() {
      ${VRF_PROTECTION_HELPERS_JS}
      window.__manganessSmoke = {
        ready: isProtectionReady,
        fetch: async function(...args) {
          const result = await fetchProtectedJson(...args);
          return { ...result, challenge: challengeBody(result.data) };
        }
      };
    })();`);
    // Observe the site's own catalogue request before making any adapter requests.
    const sourceOrigin = new URL(MANGA_API_URL).origin;
    const control = page
      .waitForResponse(
        (response) => {
          const url = new URL(response.url());
          return (
            url.origin === sourceOrigin &&
            url.pathname.startsWith('/api/') &&
            /\/(?:top-titles|titles)(?:\/|$)/.test(url.pathname) &&
            response.status() === 200 &&
            response.headers()['content-type']?.includes('application/json') ===
              true
          );
        },
        { timeout: 30000 }
      )
      .catch(() => null);
    stage = 'MangaFire homepage';
    const response = await page.goto(MANGA_API_URL, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    const status = response?.status();
    // Like the app's WebView, allow the site's own verification to finish after a 403.
    assert(status === 200 || status === 403, `Homepage HTTP ${status}`);
    if (status === 403)
      console.log(
        `Homepage HTTP 403 (${JSON.stringify(await page.title())}); waiting for normal browser verification.`
      );
    stage = 'protection module readiness';
    const [readiness, source] = await Promise.allSettled([
      page.waitForFunction('window.__manganessSmoke.ready()', undefined, {
        timeout: 30000,
      }),
      control,
    ]);
    sourceVerified =
      source.status === 'fulfilled' &&
      source.value != null &&
      (await page
        .locator('a[href*="/title/"], a[href*="/manga/"]')
        .first()
        .waitFor({ state: 'visible', timeout: 5000 })
        .then(
          () => true,
          () => false
        ));
    if (readiness.status === 'rejected') {
      if (sourceVerified)
        throw new MangaFireAdapterError(
          'protection discovery failed on a working site'
        );
      throw readiness.reason;
    }
    console.log(
      `Independent MangaFire catalogue control: ${sourceVerified ? 'verified' : 'not verified'}.`
    );

    async function read<T>(path: string, params: Record<string, unknown> = {}) {
      stage = path;
      const result = await page.evaluate(
        async ({ path, params, request, adapterErrorCode }) => {
          try {
            return await (
              window as unknown as SmokeWindow
            ).__manganessSmoke.fetch(path, params, request);
          } catch (error) {
            if (
              error &&
              typeof error === 'object' &&
              'code' in error &&
              error.code === adapterErrorCode
            )
              return { status: 0, data: null, adapterFailure: true };
            throw error;
          }
        },
        {
          path,
          params,
          request: mapMangaFireV2Request(path, params),
          adapterErrorCode: MANGA_FIRE_ADAPTER_ERROR,
        }
      );
      assert(!result.challenge, `${path}: browser verification required`);
      if (result.adapterFailure)
        throw new MangaFireAdapterError('supported adapters exhausted');
      assert.equal(result.status, 200, `${path}: HTTP ${result.status}`);
      return normalizeMangaFireV2Response(path, result.data) as T;
    }

    // Match fetchTrendingTitles and fetchTitleChaptersPage, not synthetic one-item queries.
    const trending = await read<ApiPaginated<ApiTitleSummary>>('/top-titles', {
      type: 'trending',
      days: 7,
      limit: 30,
    });
    assert(trending.items.length, 'No live reader sample available');

    // Use live catalogue IDs so normal title/chapter ID migrations do not break the monitor.
    const title = await read<{ data: ApiTitleDetails }>(
      `/titles/${trending.items[0]!.hid}`
    );
    const language = title.data.languages?.includes('en')
      ? 'en'
      : title.data.languages?.[0] || 'en';
    const chapterPath = `/titles/${title.data.hid}/chapters`;
    const chapters = await read<ApiPaginated<ApiChapterSummary>>(chapterPath, {
      language,
      page: 1,
    });
    assert(chapters.items.length, 'Selected title has no chapters');
    if (chapters.meta?.hasNext) {
      const next = await read<ApiPaginated<ApiChapterSummary>>(chapterPath, {
        language,
        page: 2,
      });
      assert(next.items.length, 'Next chapter page is empty');
      if (next.items[0]!.id === chapters.items[0]!.id)
        throw new MangaFireAdapterError('chapter pagination repeated page one');
    }
    const chapter = await read<{ data: { pages: ApiChapterPage[] } }>(
      `/chapters/${chapters.items[0]!.id}`
    );
    assert(chapter.data.pages.length, 'Reader returned no page images');
    stage = 'reader image download';
    await page.evaluate((url) => {
      const image = new Image();
      image.dataset.mangafireSmoke = 'true';
      image.referrerPolicy = 'origin';
      image.src = url;
      document.body.append(image);
    }, chapter.data.pages[0]!.url);
    await page.waitForFunction(
      () => {
        const image = document.querySelector<HTMLImageElement>(
          'img[data-mangafire-smoke]'
        );
        return image != null && image.naturalWidth > 0;
      },
      undefined,
      { timeout: 20000 }
    );
    console.log(
      'MangaNess reader check passed: production signing/decoding, title, chapter pagination, page extraction, and reader image.'
    );
  } finally {
    await browser.close();
  }
}

async function checkWithRecovery() {
  try {
    await main();
  } catch (error) {
    if (!sourceVerified || !isMangaFireAdapterError(error)) throw error;
    // The app also permits one fresh-document recovery before reporting incompatibility.
    console.log(
      'Retrying adapter compatibility once with a fresh browser session.'
    );
    sourceVerified = false;
    stage = 'browser startup';
    await main();
  }
}

checkWithRecovery().catch((error: unknown) => {
  const diagnostic = classifyMonitorFailure(error, stage, sourceVerified);
  const adapterFailure = diagnostic.kind === 'adapter';
  const label = adapterFailure
    ? 'MangaNess adapter failure'
    : 'Reader check inconclusive';
  try {
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `diagnostic=${JSON.stringify(diagnostic)}\nadapter_failure=${adapterFailure}\n`
      );
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `## ${label}\n\n**Stage:** ${stage}\n\n${diagnostic.message.replace(/`/g, "'")}\n\n${adapterFailure ? 'The source control worked, but the production adapter remained incompatible after recovery.' : 'Source access, verification, or transport was not reliable enough to establish a reader-method regression. No Discord alert is sent.'}\n`
      );
  } catch {
    console.error('Could not save monitor diagnostic output.');
  }
  console.error(`::${adapterFailure ? 'error' : 'warning'}::${label}`);
  console.error(`${label} at ${stage}: ${diagnostic.message}`);
  process.exitCode = 1;
});
