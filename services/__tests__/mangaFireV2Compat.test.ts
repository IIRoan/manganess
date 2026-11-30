import {
  mapMangaFireV2Request,
  normalizeMangaFireV2Response,
} from '../mangaFireV2Compat';
import { extractChapterIdFromUrl, mapApiChapters } from '../mangaFireApi';
import { MangaFireAdapterError } from '../mangaFireAdapterError';

jest.mock('@/utils/logger', () => ({
  logger: () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }),
}));

describe('MangaFire v2 compatibility', () => {
  it('maps home requests to the current endpoints without mutating the originals', () => {
    const params = { type: 'trending', days: 7, limit: 30 };
    expect(mapMangaFireV2Request('/top-titles', params)).toEqual({
      path: '/titles/top',
      params: { type: 'popular', days: 7, limit: 30 },
    });
    expect(params.type).toBe('trending');
    expect(
      mapMangaFireV2Request('/top-titles', {
        'order[chapter_updated_at]': 'desc',
        limit: 30,
      })
    ).toEqual({
      path: '/titles',
      params: { 'order[chapter_updated_at]': 'desc', limit: 30, with_total: 1 },
    });
  });

  it('requests chapter totals and descending pagination', () => {
    expect(
      mapMangaFireV2Request('/titles/ro8ro/chapters', {
        language: 'en',
        page: 2,
      })
    ).toEqual({
      path: '/titles/ro8ro/chapters',
      params: { language: 'en', page: 2, order: 'desc', with_total: 1 },
    });
  });

  it('preserves title identities and normalizes the home/search payload', () => {
    expect(
      normalizeMangaFireV2Response('/titles', {
        data: [{ id: 'ro8ro', title: 'Test', latest_chapter: 172 }],
        meta: { page: 1, limit: 30, has_more: true, total: 90, last_page: 3 },
      })
    ).toMatchObject({
      items: [{ id: 'ro8ro', hid: 'ro8ro', title: 'Test', latestChapter: 172 }],
      meta: { page: 1, perPage: 30, hasNext: true, total: 90, lastPage: 3 },
    });
  });

  it('normalizes synopsis, alternate titles and rating on title details', () => {
    expect(
      normalizeMangaFireV2Response('/titles/ro8ro', {
        data: {
          id: 'ro8ro',
          title: 'Test',
          alt_titles: ['Other'],
          synopsis_html: '<p>Synopsis</p>',
          rating: { average: 7.7, count: 373 },
        },
      })
    ).toMatchObject({
      data: {
        hid: 'ro8ro',
        altTitles: ['Other'],
        synopsisHtml: '<p>Synopsis</p>',
        rating: 7.7,
        ratingCount: 373,
      },
    });
  });

  it('keeps alphanumeric chapter IDs usable through listing, navigation and reading', () => {
    const response = normalizeMangaFireV2Response('/titles/ro8ro/chapters', {
      data: [{ id: '4n0zqp7', number: 172, created_at: 1795262402 }],
      meta: { page: 1, limit: 50, last_page: 6, has_more: true },
    }) as { items: Parameters<typeof mapApiChapters>[0] };
    const chapters = mapApiChapters(response.items);
    expect(chapters[0]?.url).toBe('/chapter/4n0zqp7');
    expect(extractChapterIdFromUrl(chapters[0]?.url ?? '')).toBe('4n0zqp7');
    expect(
      extractChapterIdFromUrl('https://mangafire.to/api/v2/chapters/4n0zqp7')
    ).toBe('4n0zqp7');
    expect(extractChapterIdFromUrl('/chapter/5438730')).toBe('5438730');
    expect(extractChapterIdFromUrl('/chapter/bad%20id')).toBeNull();
    const pages = [{ url: 'https://cdn.example/page.jpg' }];
    expect(
      normalizeMangaFireV2Response('/chapters/4n0zqp7', {
        data: { pages: { items: pages } },
      })
    ).toEqual({ data: { pages } });
  });

  it.each([
    '<html>Maintenance</html>',
    null,
    {},
    { message: 'Missing token.', code: 'missing_token' },
    { data: [{ title: 'Missing ID' }] },
    { data: [{ id: 'bad/id', title: 'Bad' }] },
    { data: [{ id: 'test', title: '' }] },
    { data: [null] },
  ])(
    'rejects unknown/malformed success data instead of caching an empty list: %j',
    (value) => {
      expect(() => normalizeMangaFireV2Response('/titles', value)).toThrow(
        MangaFireAdapterError
      );
    }
  );

  it.each([
    { items: [{ id: 4, hid: 'test', title: 'Test', latestChapter: 8 }] },
    { data: { items: [{ id: 'test', title: 'Test', latestChapter: 8 }] } },
    { results: [{ id: 'test', title: 'Test', latest_chapter: 8 }] },
    [{ id: 'test', title: 'Test', latest_chapter: 8 }],
  ])('normalizes recognized legacy and wrapped list envelopes: %j', (value) => {
    expect(normalizeMangaFireV2Response('/titles', value)).toMatchObject({
      items: [{ hid: 'test', title: 'Test', latestChapter: 8 }],
    });
  });

  it('preserves legitimate empty search results', () => {
    expect(normalizeMangaFireV2Response('/titles', { data: [] })).toMatchObject(
      { items: [] }
    );
  });

  it('preserves legacy detail fields and numeric ratings', () => {
    expect(
      normalizeMangaFireV2Response('/titles/test', {
        id: 4,
        hid: 'test',
        title: 'Test',
        synopsisHtml: 'Legacy',
        rating: 8.5,
        ratingCount: 17,
      })
    ).toMatchObject({
      data: {
        hid: 'test',
        synopsisHtml: 'Legacy',
        rating: 8.5,
        ratingCount: 17,
      },
    });
  });

  it('derives chapter continuation from numeric-string pagination totals', () => {
    expect(
      normalizeMangaFireV2Response('/titles/test/chapters', {
        items: [{ id: 'chapter', number: '1' }],
        pagination: {
          current_page: '1',
          per_page: '1',
          total: '3',
          has_more: false,
        },
      })
    ).toMatchObject({
      meta: { page: 1, perPage: 1, total: 3, lastPage: 3, hasNext: true },
    });
  });

  it.each([
    { data: [{ id: 'chapter', number: 1 }] },
    { data: [], meta: { has_more: true } },
    { data: [{ id: 'chapter', number: 1 }], meta: { total: 0 } },
    { data: [{ id: 'chapter' }], meta: { has_more: false } },
  ])('refuses ambiguous or inconsistent chapter lists: %j', (value) => {
    expect(() =>
      normalizeMangaFireV2Response('/titles/test/chapters', value)
    ).toThrow(MangaFireAdapterError);
  });

  it.each([
    { page: 2, limit: 1, total: 3, last_page: 2, has_more: false },
    { page: 2, limit: 1, total: 2, last_page: 2, has_more: true },
  ])('does not truncate chapters when pagination disagrees: %j', (meta) => {
    expect(
      normalizeMangaFireV2Response('/titles/test/chapters', {
        data: [{ id: 'chapter', number: 2 }],
        meta,
      })
    ).toMatchObject({ meta: { lastPage: 3, hasNext: true } });
  });

  it('normalizes ISO/millisecond chapter timestamps', () => {
    const normalized = normalizeMangaFireV2Response('/titles/test/chapters', {
      data: [
        { id: 'a', number: 1, created_at: '2026-01-01T00:00:00Z' },
        { id: 'b', number: 2, createdAt: 1767225600000 },
      ],
      meta: { has_more: false },
    });
    expect(normalized).toMatchObject({
      items: [{ createdAt: 1767225600 }, { createdAt: 1767225600 }],
    });
  });

  it('accepts page arrays and protocol-relative/string URLs', () => {
    expect(
      normalizeMangaFireV2Response('/chapters/chapter', {
        pages: ['//cdn.example/page.jpg'],
      })
    ).toMatchObject({
      data: { pages: [{ url: 'https://cdn.example/page.jpg' }] },
    });
  });

  it.each([
    { data: ['https://cdn.example/page.jpg'] },
    { data: { images: ['https://cdn.example/page.jpg'] } },
  ])('normalizes recognized flat/image page envelopes: %j', (value) => {
    expect(
      normalizeMangaFireV2Response('/chapters/chapter', value)
    ).toMatchObject({
      data: { pages: [{ url: 'https://cdn.example/page.jpg' }] },
    });
  });

  it.each([
    null,
    {},
    ['javascript:alert(1)'],
    [{ url: 'file:///private/image.jpg' }],
    [null],
  ])('rejects unsafe/missing page data: %j', (pages) => {
    expect(() =>
      normalizeMangaFireV2Response('/chapters/chapter', { data: { pages } })
    ).toThrow(MangaFireAdapterError);
  });
});
