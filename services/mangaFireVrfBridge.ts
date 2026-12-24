import { reportWait } from '@/services/telemetryService';
import { logger } from '@/utils/logger';
import { VRF_PROTECTION_HELPERS_JS } from '@/services/mangaFireProtectionScript';
import {
  isMangaFireAdapterError,
  MANGA_FIRE_ADAPTER_ERROR,
  MangaFireAdapterError,
} from '@/services/mangaFireAdapterError';
import {
  mapMangaFireV2Request,
  normalizeMangaFireV2Response,
} from '@/services/mangaFireV2Compat';

export interface VrfRequest {
  path: string;
  params?: Record<string, unknown>;
}

interface PendingVrfRequest extends VrfRequest {
  id: string;
  resolve: (vrf: string) => void;
  reject: (error: Error) => void;
  timeoutId: ReturnType<typeof setTimeout>;
}

interface PendingApiRequest {
  id: string;
  path: string;
  resolve: (result: { status: number; data: unknown }) => void;
  reject: (error: Error) => void;
  timeoutId: ReturnType<typeof setTimeout>;
  validateStatus: (status: number) => boolean;
}

type VrfHostMessage =
  | { type: 'ready'; discovery?: string }
  | { type: 'challenge'; title?: string }
  | { type: 'probe'; title?: string; snippet?: string }
  | { type: 'vrf'; id: string; vrf?: string | null; error?: string }
  | {
      type: 'api';
      id: string;
      status?: number;
      data?: unknown;
      error?: string;
      errorCode?: string;
      adapterFailure?: boolean;
      adapterAttempts?: number;
      retryAfter?: string;
      apiVersion?: number;
      vrfAttached?: boolean;
      vrfLength?: number;
      protected?: boolean;
    };

export interface MangaFireVrfHostHandles {
  reload?: (options?: { force?: boolean }) => void;
}

export interface MangaFireVrfHostEvent {
  type: 'loadEnd' | 'httpError' | 'terminated' | 'error';
  url?: string;
  title?: string;
  statusCode?: number;
  description?: string;
}

export interface MangaFireHostFetchOptions {
  validateStatus?: (status: number) => boolean;
}

const REQUEST_TIMEOUT_MS = 20000;
const HOST_RELOAD_AFTER_MS = 10000;
export const MANGA_FIRE_ADAPTER_RECOVERY_COOLDOWN_MS = 60000;
export const MANGA_FIRE_VRF_CHALLENGE_WAIT_MS = 180000;

export interface MangaFireVrfHostUiState {
  challengeVisible: boolean;
  ready: boolean;
  /** Origin returned Cloudflare 52x / 5xx — fail fast, do not wait for VRF. */
  providerDown: boolean;
}
let useTestVrfToken =
  process.env.NODE_ENV === 'test' || typeof jest !== 'undefined';

export function resetMangaFireVrfBridgeForTests(options?: {
  useTestToken?: boolean;
}) {
  mangaFireVrfBridge.detachHost();
  useTestVrfToken =
    options?.useTestToken ??
    (process.env.NODE_ENV === 'test' || typeof jest !== 'undefined');
}

export function setMangaFireVrfBridgeProductionModeForTests() {
  useTestVrfToken = false;
}

export function shouldProxyMangaFireApi(): boolean {
  return !useTestVrfToken;
}

function createHttpError(
  status: number,
  data: unknown,
  message?: string,
  retryAfter?: string
) {
  return Object.assign(
    new Error(message || `Request failed with status code ${status}`),
    {
      response: {
        status,
        data,
        ...(retryAfter ? { headers: { 'retry-after': retryAfter } } : {}),
      },
    }
  );
}

function isCloudflareChallenge(data: unknown): boolean {
  if (typeof data !== 'string') {
    return false;
  }
  return /just a moment|cf-mitigated|cf-browser-verification|challenge-platform/i.test(
    data
  );
}

function isCloudflareChallengeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const message = String((error as { message?: string }).message ?? '');
  return message.includes('Cloudflare verification detected');
}

export { VRF_PROTECTION_HELPERS_JS } from '@/services/mangaFireProtectionScript';
function isOriginDownHttpStatus(status?: number): boolean {
  return status != null && status >= 500;
}

function originDownStatusFromTitle(title?: string): number | null {
  if (!title) return null;
  const match = title.match(/\b(52[123]|503|502|500)\b/);
  return match ? Number(match[1]) : null;
}

class MangaFireVrfBridge {
  private ready = false;
  private hostAttached = false;
  private webViewInject: ((script: string) => void) | null = null;
  private webViewReload: ((options?: { force?: boolean }) => void) | null =
    null;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private challengeSeen = false;
  private challengeDismissed = false;
  private lastHostEvent: string | null = null;
  /** Set when Cloudflare returns origin-down (521–523) for the host document. */
  private originDownStatus: number | null = null;
  private originDownAt = 0;
  private pending: PendingVrfRequest[] = [];
  private pendingApi: PendingApiRequest[] = [];
  private uiListeners = new Set<(state: MangaFireVrfHostUiState) => void>();
  private readyWaiters: Array<{
    resolve: () => void;
    reject: (error: Error) => void;
    timeoutId: ReturnType<typeof setTimeout>;
  }> = [];
  private challengeRecovery: Promise<void> | null = null;
  private adapterRecovery: Promise<void> | null = null;
  private adapterGeneration = 0;
  private lastAdapterRecoveryAt: number | null = null;
  private awaitingAdapterLoad = false;

  attachHost(
    injectJavaScript: (script: string) => void,
    handles?: MangaFireVrfHostHandles
  ) {
    this.hostAttached = true;
    this.webViewInject = injectJavaScript;
    this.webViewReload = handles?.reload ?? null;
    this.flushReadyWaiters();
  }

  detachHost() {
    this.hostAttached = false;
    this.webViewInject = null;
    this.webViewReload = null;
    this.ready = false;
    this.challengeSeen = false;
    this.challengeDismissed = false;
    this.lastHostEvent = null;
    this.originDownStatus = null;
    this.challengeRecovery = null;
    this.adapterRecovery = null;
    this.adapterGeneration += 1;
    this.lastAdapterRecoveryAt = null;
    this.awaitingAdapterLoad = false;
    this.clearReloadTimer();
    this.notifyHostUi();
    this.rejectAllPending(new Error('MangaFire VRF host detached'));
  }

  /**
   * Clear a prior origin-down flag and reload the host WebView so Refresh /
   * auto-retry can re-probe MangaFire instead of failing instantly.
   */
  beginOriginRecheck() {
    if (this.originDownStatus == null) {
      return;
    }
    this.originDownStatus = null;
    this.ready = false;
    this.challengeSeen = false;
    this.challengeDismissed = false;
    this.clearReloadTimer();
    this.notifyHostUi();
    this.webViewReload?.({ force: true });
  }

  subscribeHostUi(
    listener: (state: MangaFireVrfHostUiState) => void
  ): () => void {
    this.uiListeners.add(listener);
    listener(this.getHostUiState());
    return () => {
      this.uiListeners.delete(listener);
    };
  }

  dismissChallenge() {
    this.challengeDismissed = true;
    this.notifyHostUi();
    logger().warn('Network', 'Cloudflare verification dismissed');
    this.rejectAllPending(new Error('Cloudflare verification dismissed'));
  }

  reportHostEvent(event: MangaFireVrfHostEvent) {
    const details = [
      event.type,
      event.url,
      event.title,
      event.statusCode != null ? `status=${event.statusCode}` : null,
      event.description,
    ]
      .filter(Boolean)
      .join(' ');
    this.lastHostEvent = details;
    if (event.type === 'loadEnd') {
      this.awaitingAdapterLoad = false;
    }

    if (event.type === 'terminated') {
      this.ready = false;
      this.challengeSeen = false;
      this.challengeDismissed = false;
      this.notifyHostUi();
      // The dead page can never answer. A new generation makes fetchJson wait
      // for the replacement and ask again.
      this.adapterGeneration += 1;
      this.rejectInFlight(new MangaFireAdapterError('host restarted'));
      return;
    }

    // Document-level Cloudflare interstitials arrive as HTTP 403.
    if (event.type === 'httpError' && event.statusCode === 403) {
      this.markChallengeVisible('Cloudflare 403');
      return;
    }

    // Origin offline (Cloudflare 522 etc.) — fail immediately, do not wait
    // for the protection module on the error HTML page.
    if (
      event.type === 'httpError' &&
      isOriginDownHttpStatus(event.statusCode)
    ) {
      this.markOriginDown(event.statusCode ?? 522);
      return;
    }

    if (event.type === 'error') {
      this.markOriginDown(522);
    }
  }

  private markOriginDown(status: number) {
    this.originDownAt = Date.now();
    if (
      this.originDownStatus === status &&
      !this.readyWaiters.length &&
      !this.pending.length &&
      !this.pendingApi.length
    ) {
      return;
    }
    this.originDownStatus = status;
    this.ready = false;
    this.challengeSeen = false;
    this.clearReloadTimer();
    this.notifyHostUi();
    logger().warn('Network', 'MangaFire origin unreachable', { status });
    this.rejectAllPending(
      createHttpError(
        status,
        null,
        `MangaFire is currently unreachable (HTTP ${status})`
      )
    );
  }

  markReady() {
    // Ignore a queued ready message from the old document during a repair reload.
    if (this.awaitingAdapterLoad) return;
    this.ready = true;
    this.originDownStatus = null;
    this.clearReloadTimer();
    this.flushReadyWaiters();
    this.notifyHostUi();
  }

  handleMessage(rawMessage: string) {
    let message: VrfHostMessage;
    try {
      const parsed: unknown = JSON.parse(rawMessage);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return;
      message = parsed as VrfHostMessage;
    } catch {
      return;
    }

    if (message.type === 'ready') {
      if (this.awaitingAdapterLoad) return;
      this.challengeSeen = false;
      this.challengeDismissed = false;
      this.clearReloadTimer();
      if (message.discovery) {
        logger().info('Network', 'MangaFire protection module discovered', {
          discovery: message.discovery,
        });
      }
      this.markReady();
      return;
    }

    if (message.type === 'challenge') {
      this.markChallengeVisible(message.title || 'Just a moment');
      return;
    }

    if (message.type === 'probe') {
      const downStatus = originDownStatusFromTitle(
        typeof message.title === 'string' ? message.title : undefined
      );
      if (downStatus != null) {
        this.markOriginDown(downStatus);
        return;
      }
      logger().warn(
        'Network',
        'MangaFire VRF host still waiting for protection module',
        {
          title: message.title,
          snippet: message.snippet,
        }
      );
      return;
    }

    if (message.type === 'api') {
      this.resolveApiRequest(message);
      return;
    }

    if (message.type !== 'vrf' || !message.id) {
      return;
    }

    const pendingIndex = this.pending.findIndex(
      (request) => request.id === message.id
    );
    if (pendingIndex === -1) {
      return;
    }

    const request = this.pending.splice(pendingIndex, 1)[0];
    if (!request) {
      return;
    }
    clearTimeout(request.timeoutId);

    if (message.error || !message.vrf) {
      request.reject(
        new Error(message.error || 'Failed to generate MangaFire VRF token')
      );
      return;
    }

    request.resolve(message.vrf);
  }

  /**
   * Fetch MangaFire JSON from the hidden WebView so Cloudflare cookies
   * (cf_clearance) are sent. Native axios calls get challenged.
   */
  async fetchJson<T>(
    path: string,
    params?: Record<string, unknown>,
    options?: MangaFireHostFetchOptions
  ): Promise<{ status: number; data: T }> {
    if (useTestVrfToken) {
      throw new Error('MangaFire host fetch is disabled in tests');
    }

    let recoveries = 0;
    let adapterRecoveries = 0;
    while (true) {
      await this.waitUntilReady();
      const generation = this.adapterGeneration;
      try {
        return await this.performHostFetch<T>(path, params, options);
      } catch (error) {
        if (isMangaFireAdapterError(error) && adapterRecoveries < 1) {
          adapterRecoveries += 1;
          await this.beginAdapterRecovery(generation);
          continue;
        }
        if (
          !isCloudflareChallengeError(error) ||
          recoveries >= 2 ||
          !this.hostAttached ||
          this.challengeDismissed
        ) {
          throw error;
        }
        recoveries += 1;
        await this.beginChallengeRecovery();
      }
    }
  }

  /** Fetch a same-origin MangaFire HTML document with the host WebView cookies. */
  async fetchDocument(path: string): Promise<{ status: number; data: string }> {
    if (useTestVrfToken) {
      throw new Error('MangaFire host fetch is disabled in tests');
    }
    if (!path.startsWith('/') || path.startsWith('//')) {
      throw new Error('MangaFire document path must be same-origin');
    }

    let recoveries = 0;
    while (true) {
      await this.waitUntilReady();
      try {
        return await this.performHostDocumentFetch(path);
      } catch (error) {
        if (
          !isCloudflareChallengeError(error) ||
          recoveries >= 2 ||
          !this.hostAttached ||
          this.challengeDismissed
        ) {
          throw error;
        }
        recoveries += 1;
        await this.beginChallengeRecovery();
      }
    }
  }

  private performHostFetch<T>(
    path: string,
    params?: Record<string, unknown>,
    options?: MangaFireHostFetchOptions
  ): Promise<{ status: number; data: T }> {
    if (!this.webViewInject) {
      return Promise.reject(new Error('MangaFire VRF host is not available'));
    }

    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const validateStatus =
      options?.validateStatus ??
      ((status: number) => status >= 200 && status < 300);
    const script = `
      (function() {
        ${VRF_PROTECTION_HELPERS_JS}
        var requestId = ${JSON.stringify(id)};
        var path = ${JSON.stringify(path)};
        var params = ${JSON.stringify(params ?? {})};
        var v2Request = ${JSON.stringify(mapMangaFireV2Request(path, params))};
        fetchProtectedJson(path, params, v2Request)
          .then(function(result) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'api',
              id: requestId,
              status: result.status,
              data: result.data,
              apiVersion: result.apiVersion,
              adapterFailure: result.adapterFailure,
              adapterAttempts: result.adapterAttempts,
              retryAfter: result.retryAfter,
              vrfAttached: !!result.vrfAttached,
              vrfLength: result.vrfLength || 0,
              protected: result.protected
            }));
          })
          .catch(function(err) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'api',
              id: requestId,
              error: String(err && err.message ? err.message : err),
              errorCode: err && err.code
            }));
          });
        return true;
      })();
    `;

    return new Promise<{ status: number; data: T }>((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        const index = this.pendingApi.findIndex((item) => item.id === id);
        if (index !== -1) {
          this.pendingApi.splice(index, 1);
        }
        reject(new Error('Timed out waiting for MangaFire API response'));
      }, REQUEST_TIMEOUT_MS);

      this.pendingApi.push({
        id,
        path,
        resolve: (result) => resolve(result as { status: number; data: T }),
        reject,
        timeoutId,
        validateStatus,
      });

      try {
        this.webViewInject?.(script);
      } catch (error) {
        clearTimeout(timeoutId);
        this.pendingApi = this.pendingApi.filter((item) => item.id !== id);
        reject(
          error instanceof Error
            ? error
            : new Error('Failed to inject MangaFire API fetch script')
        );
      }
    });
  }

  private performHostDocumentFetch(
    path: string
  ): Promise<{ status: number; data: string }> {
    const injectJavaScript = this.webViewInject;
    if (!injectJavaScript) {
      return Promise.reject(new Error('MangaFire VRF host is not available'));
    }

    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const script = `
      (function() {
        var requestId = ${JSON.stringify(id)};
        var path = ${JSON.stringify(path)};
        fetch(path, {
          credentials: 'include',
          headers: { Accept: 'text/html,application/xhtml+xml' }
        })
          .then(function(response) {
            return response.text().then(function(text) {
              window.ReactNativeWebView.postMessage(JSON.stringify({
                type: 'api',
                id: requestId,
                status: response.status,
                data: text
              }));
            });
          })
          .catch(function(err) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'api',
              id: requestId,
              error: String(err && err.message ? err.message : err)
            }));
          });
        return true;
      })();
    `;

    return new Promise<{ status: number; data: string }>((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        const index = this.pendingApi.findIndex((item) => item.id === id);
        if (index !== -1) {
          this.pendingApi.splice(index, 1);
        }
        reject(new Error('Timed out waiting for MangaFire document response'));
      }, REQUEST_TIMEOUT_MS);

      this.pendingApi.push({
        id,
        path,
        resolve: (result) =>
          resolve(result as { status: number; data: string }),
        reject,
        timeoutId,
        validateStatus: (status) => status >= 200 && status < 300,
      });

      try {
        injectJavaScript(script);
      } catch (error) {
        clearTimeout(timeoutId);
        this.pendingApi = this.pendingApi.filter((item) => item.id !== id);
        reject(
          error instanceof Error
            ? error
            : new Error('Failed to inject MangaFire document fetch script')
        );
      }
    });
  }

  private markChallengeVisible(reason: string) {
    if (!this.challengeSeen || this.ready) {
      logger().warn('Network', 'MangaFire VRF host hit Cloudflare challenge', {
        title: reason,
      });
    }
    this.ready = false;
    this.challengeSeen = true;
    this.challengeDismissed = false;
    this.extendReadyWaitersForChallenge();
    this.notifyHostUi();
  }

  private beginChallengeRecovery(): Promise<void> {
    if (this.challengeRecovery) {
      return this.challengeRecovery;
    }

    const alreadyVisible = this.challengeSeen && !this.ready;
    this.markChallengeVisible('API response');
    if (!alreadyVisible) {
      this.webViewReload?.();
    }

    this.challengeRecovery = this.waitUntilReady().finally(() => {
      this.challengeRecovery = null;
    });
    return this.challengeRecovery;
  }

  /** One shared reload per minute, never one reload per failed concurrent read. */
  private beginAdapterRecovery(generation: number): Promise<void> {
    if (this.adapterRecovery) return this.adapterRecovery;
    if (
      !this.hostAttached ||
      !this.webViewReload ||
      this.challengeSeen ||
      this.originDownStatus != null
    ) {
      return Promise.reject(new MangaFireAdapterError('recovery unavailable'));
    }
    if (generation !== this.adapterGeneration) return this.waitUntilReady();
    const now = Date.now();
    if (
      this.lastAdapterRecoveryAt != null &&
      now - this.lastAdapterRecoveryAt < MANGA_FIRE_ADAPTER_RECOVERY_COOLDOWN_MS
    ) {
      return Promise.reject(
        new MangaFireAdapterError('automatic recovery paused')
      );
    }
    this.lastAdapterRecoveryAt = now;
    this.adapterGeneration += 1;
    this.ready = false;
    this.awaitingAdapterLoad = true;
    this.rejectAllPending(new MangaFireAdapterError('host refreshing'));
    const recovery = this.waitUntilReady().finally(() => {
      if (this.adapterRecovery === recovery) this.adapterRecovery = null;
    });
    this.adapterRecovery = recovery;
    this.clearReloadTimer();
    this.notifyHostUi();
    logger().warn(
      'Network',
      'Refreshing MangaFire adapter after protocol mismatch'
    );
    try {
      this.webViewReload();
    } catch {
      this.awaitingAdapterLoad = false;
      this.rejectAllPending(new MangaFireAdapterError('host refresh failed'));
    }
    return recovery;
  }

  private resolveApiRequest(message: Extract<VrfHostMessage, { type: 'api' }>) {
    if (!message.id) {
      return;
    }

    const pendingIndex = this.pendingApi.findIndex(
      (request) => request.id === message.id
    );
    if (pendingIndex === -1) {
      return;
    }

    const request = this.pendingApi.splice(pendingIndex, 1)[0];
    if (!request) {
      return;
    }
    clearTimeout(request.timeoutId);

    if (message.error) {
      request.reject(
        message.errorCode === MANGA_FIRE_ADAPTER_ERROR
          ? new MangaFireAdapterError('signing or decoding')
          : new Error(message.error)
      );
      return;
    }

    const status = typeof message.status === 'number' ? message.status : 0;
    const data = message.data;

    if (isCloudflareChallenge(data)) {
      logger().warn('Network', 'MangaFire host API hit Cloudflare challenge', {
        path: request.path,
        status,
      });
      request.reject(
        createHttpError(status || 403, data, 'Cloudflare verification detected')
      );
      return;
    }

    if (message.adapterFailure === true) {
      request.reject(new MangaFireAdapterError('supported adapters exhausted'));
      return;
    }

    if (!request.validateStatus(status)) {
      const body =
        typeof data === 'string'
          ? data.replace(/\s+/g, ' ').trim().slice(0, 240)
          : data && typeof data === 'object'
            ? JSON.stringify(data).slice(0, 240)
            : undefined;
      logger().warn('Network', 'MangaFire host API rejected', {
        path: request.path,
        status,
        vrfAttached: message.vrfAttached ?? null,
        vrfLength: message.vrfLength ?? null,
        protected: message.protected ?? null,
        ...(body ? { body } : {}),
      });
      request.reject(
        createHttpError(
          status,
          data,
          undefined,
          typeof message.retryAfter === 'string'
            ? message.retryAfter
            : undefined
        )
      );
      return;
    }

    try {
      const normalized =
        (message.apiVersion === 1 || message.apiVersion === 2) &&
        status >= 200 &&
        status < 300
          ? normalizeMangaFireV2Response(request.path, data)
          : data;
      if (
        typeof message.adapterAttempts === 'number' &&
        message.adapterAttempts > 1
      ) {
        logger().info('Network', 'MangaFire adapter recovered automatically', {
          apiVersion: message.apiVersion,
          attempts: Math.min(message.adapterAttempts, 4),
        });
      }
      request.resolve({ status, data: normalized });
    } catch (error) {
      request.reject(
        error instanceof Error ? error : new MangaFireAdapterError()
      );
    }
  }

  async getVrfToken(
    path: string,
    params?: Record<string, unknown>
  ): Promise<string | null> {
    if (useTestVrfToken) {
      return 'test-vrf-token';
    }

    const moduleStartedAt = Date.now();
    try {
      await this.waitUntilReady();
    } finally {
      reportWait('vrf_module', Date.now() - moduleStartedAt);
    }

    const vrfRequest: VrfRequest = {
      path,
      params: params ?? {},
    };
    const tokenStartedAt = Date.now();
    try {
      return await this.requestVrfToken(vrfRequest);
    } finally {
      reportWait('vrf_token', Date.now() - tokenStartedAt);
    }
  }

  private async waitUntilReady(): Promise<void> {
    // One failed load (say, starting offline) must not block every later one.
    if (
      this.originDownStatus != null &&
      Date.now() - this.originDownAt >= HOST_RELOAD_AFTER_MS
    ) {
      this.beginOriginRecheck();
    }

    if (this.originDownStatus != null) {
      throw createHttpError(
        this.originDownStatus,
        null,
        `MangaFire is currently unreachable (HTTP ${this.originDownStatus})`
      );
    }

    if (this.ready && !this.challengeSeen) {
      return;
    }

    if (!this.hostAttached) {
      throw new Error('MangaFire VRF host is not available');
    }

    if (this.challengeSeen && this.challengeDismissed) {
      this.challengeDismissed = false;
      this.notifyHostUi();
    }

    this.scheduleHostReloadIfNeeded();

    await new Promise<void>((resolve, reject) => {
      const timeoutId = setTimeout(
        () => {
          const index = this.readyWaiters.findIndex(
            (waiter) => waiter.timeoutId === timeoutId
          );
          if (index !== -1) {
            this.readyWaiters.splice(index, 1);
          }
          reject(new Error(this.buildReadyTimeoutMessage()));
        },
        this.challengeSeen
          ? MANGA_FIRE_VRF_CHALLENGE_WAIT_MS
          : REQUEST_TIMEOUT_MS
      );

      this.readyWaiters.push({ resolve, reject, timeoutId });
    });
  }

  private extendReadyWaitersForChallenge() {
    for (const waiter of this.readyWaiters) {
      clearTimeout(waiter.timeoutId);
      waiter.timeoutId = setTimeout(() => {
        const index = this.readyWaiters.indexOf(waiter);
        if (index !== -1) {
          this.readyWaiters.splice(index, 1);
        }
        waiter.reject(new Error(this.buildReadyTimeoutMessage()));
      }, MANGA_FIRE_VRF_CHALLENGE_WAIT_MS);
    }
  }

  private getHostUiState(): MangaFireVrfHostUiState {
    return {
      challengeVisible:
        this.challengeSeen && !this.ready && !this.challengeDismissed,
      ready: this.ready,
      providerDown: this.originDownStatus != null,
    };
  }

  private notifyHostUi() {
    const state = this.getHostUiState();
    for (const listener of this.uiListeners) {
      listener(state);
    }
  }

  private scheduleHostReloadIfNeeded() {
    if (
      this.ready ||
      this.challengeSeen ||
      this.originDownStatus != null ||
      this.adapterRecovery ||
      (this.lastAdapterRecoveryAt != null &&
        Date.now() - this.lastAdapterRecoveryAt <
          MANGA_FIRE_ADAPTER_RECOVERY_COOLDOWN_MS) ||
      this.reloadTimer ||
      !this.webViewReload
    ) {
      return;
    }

    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      if (this.ready || this.challengeSeen) {
        return;
      }
      logger().warn(
        'Service',
        'MangaFire VRF host still not ready, reloading WebView',
        {
          lastHostEvent: this.lastHostEvent,
        }
      );
      this.webViewReload?.();
    }, HOST_RELOAD_AFTER_MS);
  }

  private clearReloadTimer() {
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
  }

  private buildReadyTimeoutMessage(): string {
    const parts = ['Timed out waiting for MangaFire protection module'];
    if (this.challengeSeen) {
      parts.push('Cloudflare challenge still active');
    }
    if (this.lastHostEvent) {
      parts.push(this.lastHostEvent);
    }
    return parts.join(' — ');
  }

  private flushReadyWaiters() {
    if (!this.ready) {
      return;
    }

    for (const waiter of this.readyWaiters) {
      clearTimeout(waiter.timeoutId);
      waiter.resolve();
    }
    this.readyWaiters = [];
  }

  private async requestVrfToken(request: VrfRequest): Promise<string> {
    if (!this.webViewInject) {
      throw new Error('MangaFire VRF host is not available');
    }

    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const script = `
      (function() {
        ${VRF_PROTECTION_HELPERS_JS}
        var requestId = ${JSON.stringify(id)};
        var path = ${JSON.stringify(request.path)};
        var params = ${JSON.stringify(request.params ?? {})};
        generateProtectionToken(path, params)
          .then(function(vrf) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'vrf',
              id: requestId,
              vrf: vrf || null
            }));
          })
          .catch(function(err) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'vrf',
              id: requestId,
              error: String(err && err.message ? err.message : err)
            }));
          });
        return true;
      })();
    `;

    return new Promise<string>((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        const index = this.pending.findIndex((item) => item.id === id);
        if (index !== -1) {
          this.pending.splice(index, 1);
        }
        reject(new Error('Timed out waiting for MangaFire VRF token'));
      }, REQUEST_TIMEOUT_MS);

      const pendingRequest: PendingVrfRequest = {
        id,
        path: request.path,
        resolve,
        reject,
        timeoutId,
      };
      if (request.params) {
        pendingRequest.params = request.params;
      }
      this.pending.push(pendingRequest);

      try {
        this.webViewInject?.(script);
      } catch (error) {
        clearTimeout(timeoutId);
        this.pending = this.pending.filter((item) => item.id !== id);
        reject(
          error instanceof Error
            ? error
            : new Error('Failed to inject MangaFire VRF script')
        );
      }
    });
  }

  private rejectInFlight(error: Error) {
    for (const request of this.pending) {
      clearTimeout(request.timeoutId);
      request.reject(error);
    }
    this.pending = [];

    for (const request of this.pendingApi) {
      clearTimeout(request.timeoutId);
      request.reject(error);
    }
    this.pendingApi = [];
  }

  private rejectAllPending(error: Error) {
    this.rejectInFlight(error);

    for (const waiter of this.readyWaiters) {
      clearTimeout(waiter.timeoutId);
      waiter.reject(error);
    }
    this.readyWaiters = [];
  }
}

export const mangaFireVrfBridge = new MangaFireVrfBridge();

export function buildVrfScript(): string {
  return `
    (function() {
      ${VRF_PROTECTION_HELPERS_JS}
      // onLoadEnd and injectedJavaScript can both run in one document. Retire
      // the previous probe so DOM mutations never multiply polling loops.
      var previous = window.__manganessReadinessProbeV1;
      if (previous && typeof previous.cancel === 'function') previous.cancel();
      var notified = false;
      var challengeNotified = false;
      var probeNotified = false;
      var startedAt = Date.now();
      var timer = null;
      var observer = null;
      var stopped = false;

      function cancel() {
        stopped = true;
        if (timer != null) clearTimeout(timer);
        timer = null;
        if (observer) { try { observer.disconnect(); } catch (e) {} }
      }
      window.__manganessReadinessProbeV1 = { cancel: cancel };

      function pageSnippet() {
        try {
          return String(document.documentElement && document.documentElement.innerHTML || '').slice(0, 240);
        } catch (e) {
          return '';
        }
      }

      function looksLikeChallenge() {
        var html = pageSnippet().toLowerCase();
        var title = '';
        try { title = String(document.title || '').toLowerCase(); } catch (e) {}
        return (
          title.indexOf('just a moment') !== -1 ||
          html.indexOf('just a moment') !== -1 ||
          html.indexOf('cf-browser-verification') !== -1 ||
          html.indexOf('challenge-platform') !== -1 ||
          html.indexOf('cf-mitigated') !== -1
        );
      }

      function notifyChallenge() {
        if (challengeNotified || !looksLikeChallenge()) return;
        challengeNotified = true;
        var title = '';
        try { title = document.title || ''; } catch (e) {}
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'challenge',
          title: title
        }));
      }

      function notifyProbe() {
        if (probeNotified || notified) return;
        if (Date.now() - startedAt < 8000) return;
        probeNotified = true;
        var title = '';
        try { title = document.title || ''; } catch (e) {}
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'probe',
          title: title,
          snippet: pageSnippet()
        }));
      }

      function notifyReady() {
        if (notified || stopped) return;
        if (timer != null) clearTimeout(timer);
        timer = null;
        notifyChallenge();
        notifyProbe();
        if (!looksLikeChallenge() && isProtectionReady()) {
          notified = true;
          cancel();
          window.ReactNativeWebView.postMessage(JSON.stringify({
            type: 'ready',
            discovery: window.__manganessProtectionSource || 'unknown'
          }));
          return;
        }
        if (Date.now() - startedAt >= (challengeNotified ? MANGA_FIRE_CHALLENGE_WAIT : 30000)) {
          cancel();
          return;
        }
        timer = setTimeout(notifyReady, 250);
      }
      var MANGA_FIRE_CHALLENGE_WAIT = ${MANGA_FIRE_VRF_CHALLENGE_WAIT_MS};
      notifyReady();
      // Modules often arrive after the initial document load (ESM/polyfill).
      try {
        if (!stopped && typeof MutationObserver === 'function' && document.documentElement) {
          observer = new MutationObserver(function() {
            if (timer == null) notifyReady();
          });
          observer.observe(document.documentElement, { childList: true, subtree: true });
        }
      } catch (e) {}
      true;
    })();
  `;
}

export async function appendVrfParams(
  path: string,
  params?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const vrf = await mangaFireVrfBridge.getVrfToken(path, params);
  if (!vrf) {
    return { ...(params ?? {}) };
  }

  return {
    ...(params ?? {}),
    vrf,
  };
}

export function logVrfFailure(path: string, error: unknown) {
  logger().error('Network', 'Failed to acquire MangaFire VRF token', {
    path,
    error,
  });
}
