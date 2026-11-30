export const MANGA_FIRE_ADAPTER_ERROR = 'MANGAFIRE_ADAPTER_INCOMPATIBLE';

/** A protocol mismatch, not an outage, rate limit, or missing manga/chapter. */
export class MangaFireAdapterError extends Error {
  readonly code = MANGA_FIRE_ADAPTER_ERROR;

  constructor(reason = 'unrecognized response') {
    super(
      `MangaFire changed its API (${reason}). Your saved data has been kept. Please try again or check for an app update.`
    );
    this.name = 'MangaFireAdapterError';
  }
}

export function isMangaFireAdapterError(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === MANGA_FIRE_ADAPTER_ERROR
  );
}
