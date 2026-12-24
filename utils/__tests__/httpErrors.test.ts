import {
  getApiRetryDelayMs,
  getForbiddenMaxRetries,
  isForbiddenError,
  isNotFoundError,
  isProviderDownError,
  isRateLimitError,
  RATE_LIMIT_NO_CACHE_MESSAGE,
  RATE_LIMIT_USING_CACHE_MESSAGE,
  summarizeApiError,
  withApiRetry,
} from '../httpErrors';

describe('httpErrors', () => {
  it('does not multiply the adapter recovery budget with generic retries', async () => {
    const error = Object.assign(new Error('Unknown MangaFire protocol'), {
      code: 'MANGAFIRE_ADAPTER_INCOMPATIBLE',
    });
    const operation = jest.fn().mockRejectedValue(error);
    await expect(withApiRetry(operation)).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(1);
    expect(isProviderDownError(error)).toBe(false);
  });
  describe('summarizeApiError', () => {
    it('includes status and JSON body from axios-style errors', () => {
      expect(
        summarizeApiError({
          message: 'Request failed with status code 403',
          response: { status: 403, data: { message: 'Missing token.' } },
        })
      ).toEqual({
        message: 'Request failed with status code 403',
        status: 403,
        body: '{"message":"Missing token."}',
      });
    });

    it('truncates HTML bodies', () => {
      const summary = summarizeApiError({
        message: 'Request failed with status code 403',
        response: { status: 403, data: `<html>${'x'.repeat(400)}</html>` },
      });
      expect(summary.status).toBe(403);
      expect(summary.body?.length).toBeLessThanOrEqual(240);
    });
  });
  describe('isRateLimitError', () => {
    it('detects axios 429 responses', () => {
      expect(isRateLimitError({ response: { status: 429 } })).toBe(true);
    });

    it('detects 429 in error messages', () => {
      expect(
        isRateLimitError(new Error('Request failed with status code 429'))
      ).toBe(true);
    });

    it('returns false for other errors', () => {
      expect(isRateLimitError(new Error('Network Error'))).toBe(false);
      expect(isRateLimitError(null)).toBe(false);
    });
  });

  describe('isForbiddenError', () => {
    it('detects axios 403 responses', () => {
      expect(isForbiddenError({ response: { status: 403 } })).toBe(true);
    });

    it('detects 403 in error messages', () => {
      expect(
        isForbiddenError(new Error('Request failed with status code 403'))
      ).toBe(true);
    });
  });

  describe('isNotFoundError', () => {
    it('detects axios 404 responses', () => {
      expect(isNotFoundError({ response: { status: 404 } })).toBe(true);
    });
  });

  it('does not read a status code out of an id in the message', () => {
    const error = new Error('No pages found for chapter 6429403404');
    expect(isRateLimitError(error)).toBe(false);
    expect(isForbiddenError(error)).toBe(false);
    expect(isNotFoundError(error)).toBe(false);
  });

  describe('getApiRetryDelayMs', () => {
    it('uses longer delays for rate limits', () => {
      expect(getApiRetryDelayMs({ response: { status: 429 } }, 1)).toBe(5000);
      expect(getApiRetryDelayMs({ response: { status: 429 } }, 2)).toBe(15000);
    });

    it('respects Retry-After headers', () => {
      expect(
        getApiRetryDelayMs(
          {
            response: {
              status: 429,
              headers: { 'retry-after': '12' },
            },
          },
          1
        )
      ).toBe(12000);
    });

    it('uses dedicated delays for forbidden errors', () => {
      expect(getApiRetryDelayMs({ response: { status: 403 } }, 1)).toBe(1500);
      expect(getApiRetryDelayMs({ response: { status: 403 } }, 2)).toBe(3500);
      expect(getApiRetryDelayMs({ response: { status: 403 } }, 3)).toBe(7000);
    });

    it('uses exponential backoff for non-rate-limit errors', () => {
      expect(getApiRetryDelayMs(new Error('timeout'), 1)).toBe(1000);
      expect(getApiRetryDelayMs(new Error('timeout'), 2)).toBe(2000);
    });
  });

  describe('withApiRetry', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('gives up instead of holding the request for an hour-long Retry-After', async () => {
      const error429 = {
        response: { status: 429, headers: { 'retry-after': '3600' } },
      };
      const operation = jest.fn().mockRejectedValue(error429);
      const onSettled = jest.fn();

      void withApiRetry(operation).catch(onSettled);
      await jest.advanceTimersByTimeAsync(60_000);

      expect(onSettled).toHaveBeenCalledWith(error429);
      expect(operation).toHaveBeenCalledTimes(1);
    });

    it('retries intermittent 403 errors then succeeds', async () => {
      const error403 = Object.assign(
        new Error('Request failed with status code 403'),
        {
          response: { status: 403 },
        }
      );
      const operation = jest
        .fn()
        .mockRejectedValueOnce(error403)
        .mockResolvedValueOnce('ok');

      const promise = withApiRetry(operation);
      await jest.runAllTimersAsync();
      await expect(promise).resolves.toBe('ok');
      expect(operation).toHaveBeenCalledTimes(2);
    });

    it('does not retry Cloudflare verification errors', async () => {
      const error = Object.assign(
        new Error('Cloudflare verification detected'),
        { response: { status: 403 } }
      );
      const operation = jest.fn().mockRejectedValue(error);

      await expect(withApiRetry(operation)).rejects.toThrow(
        'Cloudflare verification detected'
      );
      expect(operation).toHaveBeenCalledTimes(1);
    });

    it('exhausts forbidden retries', async () => {
      const error403 = Object.assign(
        new Error('Request failed with status code 403'),
        {
          response: { status: 403 },
        }
      );
      const operation = jest.fn().mockRejectedValue(error403);

      const promise = withApiRetry(operation).catch((error) => error);
      await jest.runAllTimersAsync();
      const error = await promise;

      expect(error).toMatchObject({ response: { status: 403 } });
      expect(operation).toHaveBeenCalledTimes(getForbiddenMaxRetries());
    });
  });

  describe('isProviderDownError', () => {
    it('flags timeouts, network failures and 5xx', () => {
      expect(
        isProviderDownError({
          code: 'ECONNABORTED',
          message: 'timeout of 20000ms exceeded',
        })
      ).toBe(true);
      expect(isProviderDownError(new Error('Network Error'))).toBe(true);
      expect(
        isProviderDownError(
          new Error('Timed out waiting for MangaFire API response')
        )
      ).toBe(true);
      expect(
        isProviderDownError({ message: 'x', response: { status: 522 } })
      ).toBe(true);
      expect(
        isProviderDownError({ message: 'x', response: { status: 503 } })
      ).toBe(true);
    });

    it('ignores 4xx, Cloudflare challenge and unrelated errors', () => {
      expect(
        isProviderDownError({ message: 'x', response: { status: 403 } })
      ).toBe(false);
      expect(
        isProviderDownError({ message: 'x', response: { status: 429 } })
      ).toBe(false);
      expect(
        isProviderDownError(new Error('Cloudflare verification required'))
      ).toBe(false);
      expect(isProviderDownError(new Error('Failed to parse'))).toBe(false);
      expect(isProviderDownError(undefined)).toBe(false);
    });
  });

  it('exposes user-facing rate limit messages', () => {
    expect(RATE_LIMIT_USING_CACHE_MESSAGE).toContain('saved data');
    expect(RATE_LIMIT_NO_CACHE_MESSAGE).toContain('wait');
  });
});
