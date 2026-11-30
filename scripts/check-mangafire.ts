import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { MANGA_API_URL } from '../constants/Config';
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

type HostResult = { status: number; data: unknown; adapterFailure?: boolean };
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

async function main() {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  try {
    const page = await browser.newPage();
    await page.addInitScript(`(function() {
      ${VRF_PROTECTION_HELPERS_JS}
      window.__manganessSmoke = { ready: isProtectionReady, fetch: fetchProtectedJson };
    })();`);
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
        'Homepage HTTP 403; waiting for normal browser verification.'
      );
    stage =
      'protection module readiness (verification may be blocking the runner)';
    await page.waitForFunction('window.__manganessSmoke.ready()', undefined, {
      timeout: 30000,
    });

    async function read<T>(path: string, params: Record<string, unknown> = {}) {
      stage = path;
      const result = await page.evaluate(
        ({ path, params, request }) =>
          (window as unknown as SmokeWindow).__manganessSmoke.fetch(
            path,
            params,
            request
          ),
        { path, params, request: mapMangaFireV2Request(path, params) }
      );
      assert.equal(result.status, 200, `${path}: HTTP ${result.status}`);
      assert(!result.adapterFailure, `${path}: adapter recovery exhausted`);
      return normalizeMangaFireV2Response(path, result.data) as T;
    }

    const trending = await read<ApiPaginated<ApiTitleSummary>>('/top-titles', {
      type: 'trending',
      days: 7,
      limit: 1,
    });
    const latest = await read<ApiPaginated<ApiTitleSummary>>('/top-titles', {
      'order[chapter_updated_at]': 'desc',
      limit: 1,
    });
    assert(
      trending.items.length && latest.items.length,
      'Home feeds are empty'
    );
    const search = await read<ApiPaginated<ApiTitleSummary>>('/titles', {
      keyword: trending.items[0]!.title,
      limit: 1,
    });
    assert(
      search.items.length,
      'Search could not find a current catalogue title'
    );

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
      limit: 1,
    });
    assert(chapters.items.length, 'Selected title has no chapters');
    if (chapters.meta?.hasNext) {
      const next = await read<ApiPaginated<ApiChapterSummary>>(chapterPath, {
        language,
        page: 2,
        limit: 1,
      });
      assert(next.items.length, 'Next chapter page is empty');
      assert.notEqual(
        next.items[0]!.id,
        chapters.items[0]!.id,
        'Chapter pagination repeated page one'
      );
    }
    const chapter = await read<{ data: { pages: ApiChapterPage[] } }>(
      `/chapters/${chapters.items[0]!.id}`
    );
    assert(chapter.data.pages.length, 'Reader returned no page images');
    const genre = await read<ApiPaginated<ApiTitleSummary>>('/titles', {
      genres: ['action'],
      limit: 1,
    });
    assert(genre.items.length, 'Genre filter returned no titles');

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
      'MangaFire live check passed: home, search, details, chapter pagination, reader image, genres.'
    );
  } finally {
    await browser.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  // Do not print signed API/CDN URLs from browser exceptions.
  console.error(
    `MangaFire live check failed at ${stage}: ${message.replace(/https?:\/\/\S+/g, '[URL]')}`
  );
  process.exitCode = 1;
});
