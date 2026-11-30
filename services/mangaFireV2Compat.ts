import { MangaFireAdapterError } from './mangaFireAdapterError';

/** Keep the app/cache contract stable across supported MangaFire API versions. */
export function mapMangaFireV2Request(
  path: string,
  params: Record<string, unknown> = {}
): { path: string; params: Record<string, unknown> } {
  const mapped = { ...params };
  if (path === '/top-titles') {
    if (params.type === 'trending') {
      return { path: '/titles/top', params: { ...mapped, type: 'popular' } };
    }
    return { path: '/titles', params: { ...mapped, with_total: 1 } };
  }
  if (path.endsWith('/chapters')) {
    return { path, params: { order: 'desc', ...mapped, with_total: 1 } };
  }
  return { path, params: mapped };
}

type JsonObject = Record<string, unknown>;
function object(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

function number(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim()))
    return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function integer(value: unknown, min: number): number | undefined {
  const parsed = number(value);
  return parsed != null && Number.isSafeInteger(parsed) && parsed >= min
    ? parsed
    : undefined;
}

function boolean(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === '1' || value === 'true')
    return true;
  if (value === false || value === 0 || value === '0' || value === 'false')
    return false;
  return undefined;
}

function id(value: unknown): string | number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
    return value;
  if (
    typeof value === 'string' &&
    /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value.trim())
  )
    return value.trim();
  throw new MangaFireAdapterError('missing or invalid identifier');
}

function mapTitle(value: unknown): JsonObject {
  const title = object(value);
  const hid = String(id(title.hid ?? title.id));
  if (typeof title.title !== 'string' || !title.title.trim())
    throw new MangaFireAdapterError('missing title');
  const rating = object(title.rating);
  return {
    ...title,
    hid,
    latestChapter: title.latestChapter ?? title.latest_chapter,
    chapterUpdatedAt: title.chapterUpdatedAt ?? title.chapter_updated_at,
    altTitles: title.altTitles ?? title.alt_titles,
    synopsisHtml: title.synopsisHtml ?? title.synopsis_html,
    contentRating: title.contentRating ?? title.content_rating,
    rating:
      rating.average ??
      (typeof title.rating !== 'object' ? title.rating : undefined) ??
      title.rated_avg,
    ratingCount: title.ratingCount ?? rating.count,
  };
}

function mapChapter(value: unknown): JsonObject {
  const chapter = object(value);
  const chapterId = id(chapter.id);
  if (
    (typeof chapter.number !== 'string' || !chapter.number.trim()) &&
    (typeof chapter.number !== 'number' || !Number.isFinite(chapter.number))
  ) {
    throw new MangaFireAdapterError('missing chapter number');
  }
  const date = chapter.createdAt ?? chapter.created_at;
  let timestamp = number(date);
  if (timestamp == null && typeof date === 'string') {
    const parsed = Date.parse(date);
    if (Number.isFinite(parsed)) timestamp = parsed / 1000;
  }
  if (timestamp != null && timestamp > 1e12) timestamp /= 1000;
  return { ...chapter, id: chapterId, createdAt: timestamp };
}

/** Only unwrap known envelopes. Unknown/HTML/error bodies must never look empty. */
function envelope(value: unknown): { body: JsonObject; data: unknown } {
  let body = object(value);
  let data: unknown = Array.isArray(value)
    ? value
    : (body.data ??
      body.items ??
      body.results ??
      (body.id != null ||
      body.hid != null ||
      body.pages != null ||
      body.images != null
        ? body
        : undefined));
  for (let depth = 0; depth < 2; depth++) {
    const nested = object(data);
    if (nested.id != null || nested.hid != null) break;
    const child = nested.data ?? nested.items ?? nested.results;
    if (child == null) break;
    body = { ...body, ...nested };
    data = child;
  }
  return { body, data };
}

function pagination(
  body: JsonObject,
  count: number,
  chapters: boolean
): JsonObject {
  const meta = object(body.meta ?? body.pagination);
  const page =
    integer(meta.page ?? meta.current_page ?? meta.currentPage, 1) ?? 1;
  const perPage = integer(meta.perPage ?? meta.per_page ?? meta.limit, 1);
  const total = integer(meta.total, 0);
  let hasNext = boolean(
    meta.hasNext ?? meta.has_more ?? meta.hasMore ?? meta.has_next
  );
  // Callers trust lastPage first, so preserve every signal of later chapters.
  const lastPage =
    Math.max(
      integer(meta.lastPage ?? meta.last_page, 1) ?? 0,
      total != null && perPage != null
        ? Math.max(1, Math.ceil(total / perPage))
        : 0,
      hasNext === true ? page + 1 : 0
    ) || undefined;
  if (lastPage != null) hasNext = page < lastPage;
  if (total === 0) hasNext = false;
  if (
    chapters &&
    ((count > 0 && hasNext == null) ||
      (count === 0 && hasNext === true) ||
      (count > 0 && total === 0))
  ) {
    // Never mark a partial chapter list complete just because metadata disappeared.
    throw new MangaFireAdapterError('ambiguous chapter pagination');
  }
  return { ...meta, page, perPage, total, lastPage, hasNext: hasNext ?? false };
}

function pageImages(value: unknown): JsonObject[] {
  const images = Array.isArray(value)
    ? value
    : (object(value).items ?? object(value).data);
  if (!Array.isArray(images))
    throw new MangaFireAdapterError('missing chapter pages');
  return images.map((value) => {
    const image = typeof value === 'string' ? { url: value } : object(value);
    const raw = image.url;
    if (typeof raw !== 'string')
      throw new MangaFireAdapterError('missing page URL');
    const url = raw.startsWith('//') ? `https:${raw}` : raw;
    try {
      const parsed = new URL(url);
      if (!['https:', 'http:'].includes(parsed.protocol) || !parsed.hostname)
        throw new Error('Unsafe URL');
    } catch {
      throw new MangaFireAdapterError('invalid page URL');
    }
    return { ...image, url };
  });
}

/** Also accepts recognized legacy/camelCase envelopes after an upstream rollback. */
export function normalizeMangaFireV2Response(
  path: string,
  value: unknown
): unknown {
  const { body, data } = envelope(value);
  const chapters = path.endsWith('/chapters');
  if (path === '/top-titles' || path === '/titles' || chapters) {
    if (!Array.isArray(data))
      throw new MangaFireAdapterError('unrecognized list envelope');
    return {
      items: data.map(chapters ? mapChapter : mapTitle),
      meta: pagination(body, data.length, chapters),
    };
  }
  if (path.startsWith('/chapters/')) {
    const chapter = object(data);
    return {
      ...body,
      data: {
        ...chapter,
        pages: pageImages(
          Array.isArray(data) ? data : (chapter.pages ?? chapter.images)
        ),
      },
    };
  }
  if (path.startsWith('/titles/')) return { ...body, data: mapTitle(data) };
  return value;
}
