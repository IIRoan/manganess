import { isMangaFireAdapterError } from '@/services/mangaFireAdapterError';

const RATE_LIMIT_DELAYS_MS = [5000, 15000, 30000, 45000] as const;
/** Intermittent WAF/VRF 403s often clear after a short pause + fresh token. */
const FORBIDDEN_DELAYS_MS = [1500, 3500, 7000] as const;
const DEFAULT_API_MAX_RETRIES = 3;
/** Callers show a spinner while a retry waits, so give up on longer waits. */
const MAX_RETRY_WAIT_MS = 60000;

export const RATE_LIMIT_USING_CACHE_MESSAGE =
  'MangaFire is busy — showing your saved data. Try refreshing in a minute.';

export const RATE_LIMIT_NO_CACHE_MESSAGE =
  'MangaFire is temporarily limiting requests. Please wait a minute and try again.';

export function getErrorMessage(error: unknown): string {
  if (!error || typeof error !== 'object') {
    return String(error ?? '');
  }
  return String((error as { message?: string }).message ?? '');
}

export function getHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }

  const status = (error as { response?: { status?: number } }).response?.status;
  return typeof status === 'number' ? status : undefined;
}

function summarizeBody(body: unknown): string | undefined {
  if (body == null) {
    return undefined;
  }
  if (typeof body === 'string') {
    return body.replace(/\s+/g, ' ').trim().slice(0, 240);
  }
  if (typeof body === 'object') {
    try {
      return JSON.stringify(body).slice(0, 240);
    } catch {
      return String(body);
    }
  }
  return String(body);
}

/** Compact fields for title-detail / VRF 403 debugging. */
export function summarizeApiError(error: unknown): {
  message: string;
  status?: number;
  body?: string;
} {
  const body =
    error && typeof error === 'object'
      ? (error as { response?: { data?: unknown } }).response?.data
      : undefined;
  const status = getHttpStatus(error);
  const bodyText = summarizeBody(body);
  return {
    message: getErrorMessage(error),
    ...(status != null ? { status } : {}),
    ...(bodyText ? { body: bodyText } : {}),
  };
}

export function isRateLimitError(error: unknown): boolean {
  return getHttpStatus(error) === 429 || /\b429\b/.test(getErrorMessage(error));
}

export function isForbiddenError(error: unknown): boolean {
  return getHttpStatus(error) === 403 || /\b403\b/.test(getErrorMessage(error));
}

export function isNotFoundError(error: unknown): boolean {
  return getHttpStatus(error) === 404 || /\b404\b/.test(getErrorMessage(error));
}

export function isCloudflareError(error: unknown): boolean {
  return getErrorMessage(error).includes('Cloudflare verification');
}

export const PROVIDER_DOWN_MESSAGE =
  'MangaFire is currently unreachable. The site may be down — try again in a bit.';

const PROVIDER_DOWN_MESSAGE_PATTERN =
  /timeout|timed out|network error|network request failed|failed to fetch|ECONNABORTED|ETIMEDOUT|ECONNREFUSED|ENOTFOUND/i;

/** Origin unreachable (timeout, network failure, 5xx) — not Cloudflare challenge or 4xx. */
export function isProviderDownError(error: unknown): boolean {
  if (!error || isCloudflareError(error)) {
    return false;
  }
  const status = getHttpStatus(error);
  if (status != null) {
    return status >= 500;
  }
  const code = (error as { code?: unknown }).code;
  return PROVIDER_DOWN_MESSAGE_PATTERN.test(
    `${typeof code === 'string' ? code : ''} ${getErrorMessage(error)}`
  );
}

export function getApiRetryDelayMs(error: unknown, attempt: number): number {
  if (isRateLimitError(error)) {
    const retryAfter = (
      error as { response?: { headers?: Record<string, string> } }
    )?.response?.headers?.['retry-after'];

    if (retryAfter) {
      const seconds = Number.parseInt(String(retryAfter), 10);
      if (Number.isFinite(seconds) && seconds > 0) {
        return seconds * 1000;
      }
    }

    const index = Math.min(
      Math.max(attempt - 1, 0),
      RATE_LIMIT_DELAYS_MS.length - 1
    );
    return RATE_LIMIT_DELAYS_MS[index] ?? RATE_LIMIT_DELAYS_MS[0];
  }

  if (isForbiddenError(error)) {
    const index = Math.min(
      Math.max(attempt - 1, 0),
      FORBIDDEN_DELAYS_MS.length - 1
    );
    return FORBIDDEN_DELAYS_MS[index] ?? FORBIDDEN_DELAYS_MS[0];
  }

  return 1000 * Math.pow(2, Math.max(attempt - 1, 0));
}

export function getRateLimitMaxRetries(): number {
  return RATE_LIMIT_DELAYS_MS.length;
}

export function getForbiddenMaxRetries(): number {
  return FORBIDDEN_DELAYS_MS.length;
}

export function getEffectiveApiMaxRetries(
  error: unknown,
  defaultMax: number = DEFAULT_API_MAX_RETRIES
): number {
  if (isRateLimitError(error)) {
    return getRateLimitMaxRetries();
  }
  if (isForbiddenError(error)) {
    return getForbiddenMaxRetries();
  }
  return defaultMax;
}

export interface ApiRetryOptions {
  maxRetries?: number;
  onRetry?: (info: {
    attempt: number;
    delayMs: number;
    error: unknown;
  }) => void;
}

/**
 * Retries transient API failures (network, 5xx, 429, intermittent 403).
 * 404 is treated as permanent and is not retried.
 */
export async function withApiRetry<T>(
  operation: () => Promise<T>,
  options: ApiRetryOptions = {}
): Promise<T> {
  const maxRetries = options.maxRetries ?? DEFAULT_API_MAX_RETRIES;
  let attempt = 0;

  while (true) {
    attempt += 1;

    try {
      return await operation();
    } catch (error) {
      // The adapter already exhausted its bounded repair budget. Retrying here
      // would multiply probes/reloads and cannot teach it an unknown protocol.
      if (isNotFoundError(error) || isMangaFireAdapterError(error)) {
        throw error;
      }

      if (isCloudflareError(error)) {
        throw error;
      }

      // Origin down (522 etc.) — retrying just burns the timeout budget.
      if (isProviderDownError(error)) {
        throw error;
      }

      const effectiveMaxRetries = getEffectiveApiMaxRetries(error, maxRetries);
      const delayMs = getApiRetryDelayMs(error, attempt);
      if (attempt >= effectiveMaxRetries || delayMs > MAX_RETRY_WAIT_MS) {
        throw error;
      }

      options.onRetry?.({ attempt, delayMs, error });
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
