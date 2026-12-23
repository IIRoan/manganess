/** Reuse MangaFire's own signing/decoding inside the same-origin WebView. */
// shortcut: only known signing interfaces, add an adapter when the upstream protocol changes.
export const VRF_PROTECTION_HELPERS_JS = `
  var AUTH_PARAM_HINTS = ['vrf', 'token', 't', 'sig', 'sign', 'auth', 'key'];
  var MIN_AUTH_TOKEN_LENGTH = 12;
  var MAX_ADAPTER_ATTEMPTS = 4;
  var ADAPTER_DEADLINE_MS = 15000;

  function member(object, names) {
    for (var i = 0; object && i < names.length; i++) {
      try {
        var value = object[names[i]];
        if (value != null) return value;
      } catch (ignore) {}
    }
    return null;
  }

  function method(object, names) {
    for (var i = 0; i < names.length; i++) {
      var value = member(object, [names[i]]);
      if (typeof value === 'function') return value;
    }
    return null;
  }

  function capabilities(candidate) {
    return {
      sign: method(candidate, ['_signRequest', 'signRequest']),
      decode: method(candidate, ['_readProtectedBody', 'readProtectedBody']),
      readError: method(candidate, ['_readProtectedError', 'readProtectedError']),
      axios: member(candidate, ['axios']),
      token: method(candidate, ['getProtectionToken']),
      extend: method(candidate, ['extendClient'])
    };
  }

  function isV2ProtectionModule(candidate) {
    var c = capabilities(candidate);
    return typeof c.sign === 'function' && typeof c.decode === 'function' &&
      c.axios && typeof member(c.axios, ['create']) === 'function';
  }

  function scoreProtectionCandidate(candidate) {
    if (!candidate || (typeof candidate !== 'object' && typeof candidate !== 'function')) return 0;
    if (isV2ProtectionModule(candidate)) return 100;
    var c = capabilities(candidate);
    return (typeof c.token === 'function' ? 20 : 0) + (typeof c.extend === 'function' ? 25 : 0);
  }

  function collectProtectionCandidates() {
    var seen = [], results = [], nestedCount = 0;
    function consider(candidate, source, depth) {
      if (!candidate || (typeof candidate !== 'object' && typeof candidate !== 'function')) return;
      if (seen.indexOf(candidate) !== -1) return;
      seen.push(candidate);
      var score = scoreProtectionCandidate(candidate);
      if (score) {
        results.push({ candidate: candidate, source: source, score: score });
        return;
      }
      if (depth >= 2 || candidate === window || nestedCount >= 128) return;
      // Namespace wrappers only: no DOM traversal, prototype walks or arbitrary getters.
      var proto;
      try { proto = Object.getPrototypeOf(candidate); } catch (e) { return; }
      if (proto !== null && proto !== Object.prototype) return;
      var keys;
      try { keys = Object.getOwnPropertyNames(candidate).slice(0, 64); } catch (e) { return; }
      for (var i = 0; i < keys.length && nestedCount < 128; i++) {
        var descriptor;
        try { descriptor = Object.getOwnPropertyDescriptor(candidate, keys[i]); } catch (e) { continue; }
        if (!descriptor || !('value' in descriptor)) continue;
        var child = descriptor.value;
        if (!child || typeof child !== 'object') continue;
        nestedCount++;
        consider(child, source + '.' + keys[i], depth + 1);
      }
    }
    consider(member(window, ['__manganessEsmProtection']), 'esm', 2);
    consider(window, 'window', 2);
    var keys;
    try { keys = Object.getOwnPropertyNames(window); } catch (e) { keys = []; }
    // Inspect direct globals first so unrelated large namespaces cannot starve modules.
    for (var i = 0; i < keys.length && i < 2048; i++) {
      if (keys[i].indexOf('__manganess') === 0) continue;
      var value = member(window, [keys[i]]);
      if (scoreProtectionCandidate(value)) consider(value, keys[i], 2);
    }
    for (var j = 0; j < keys.length && j < 2048 && nestedCount < 128; j++) {
      if (keys[j].indexOf('__manganess') === 0) continue;
      consider(member(window, [keys[j]]), keys[j], 0);
    }
    results.sort(function(a, b) { return b.score - a.score; });
    return results;
  }

  function findProtectionModule() {
    var ranked = collectProtectionCandidates();
    if (!ranked.length) return null;
    window.__manganessProtectionSource = ranked[0].source;
    return ranked[0].candidate;
  }

  // The site's chunk names its functions internally ("n._signRequest=Rr") but exports
  // them under per-build letters ("export{Rr as a}"). Resolve the letters from source.
  function resolveEsmExports(source) {
    var exported = Object.create(null), names = Object.create(null);
    (source.match(/export *[{][^}]*[}]/g) || []).forEach(function(clause) {
      clause.slice(clause.indexOf('{') + 1, -1).split(',').forEach(function(part) {
        var pair = part.trim().split(/ +as +/);
        if (pair[0]) exported[pair[0]] = pair[1] || pair[0];
      });
    });
    ['axios', '_signRequest', '_readProtectedBody', '_readProtectedError'].forEach(function(name) {
      var assigned = new RegExp('[.]' + name + ' *= *([A-Za-z0-9_$]+) *[,;]').exec(source);
      if (assigned && exported[assigned[1]]) names[name] = exported[assigned[1]];
    });
    return names.axios && names._signRequest && names._readProtectedBody ? names : null;
  }

  // Since Dec 2026 the module is no longer a global. Importing its URL returns the
  // instance the page already runs, including its key/clock state.
  function loadEsmProtection() {
    var state = window.__manganessEsmLoad || (window.__manganessEsmLoad = { busy: false, retryAt: 0 });
    if (state.busy || Date.now() < state.retryAt) return;
    var urls = [];
    try {
      document.querySelectorAll('link[rel="modulepreload"][href],script[type="module"][src]').forEach(function(node) {
        var url = node.href || node.src;
        if (urls.indexOf(url) === -1) urls.push(url);
      });
    } catch (e) { return; }
    if (!urls.length) return;
    state.busy = true;
    function done() { state.busy = false; state.retryAt = Date.now() + 2000; }
    Promise.all(urls.map(function(url) {
      return fetch(url, { cache: 'force-cache' }).then(function(response) {
        return response.ok ? response.text() : '';
      }).then(function(source) { return { url: url, names: resolveEsmExports(source) }; })
        .catch(function() { return { url: url, names: null }; });
    })).then(function(chunks) {
      var chunk = chunks.filter(function(item) { return item.names; })[0];
      if (!chunk) return done();
      // An inline module script runs as page code, so it does not rely on import() in injected JS.
      var script = document.createElement('script');
      script.type = 'module';
      script.textContent = 'import * as m from ' + JSON.stringify(chunk.url) + ';' +
        'const names = ' + JSON.stringify(chunk.names) + ';' +
        'window.__manganessEsmProtection = Object.fromEntries(Object.keys(names).map(k => [k, m[names[k]]]));';
      script.onload = script.onerror = function() { script.remove(); done(); };
      document.head.appendChild(script);
    }).catch(done);
  }

  function isProtectionReady() {
    if (findProtectionModule()) return true;
    loadEsmProtection();
    return false;
  }

  function adapterState() {
    var build = member(window, ['__build']) || '';
    var state = window.__manganessAdapterStateV1;
    if (!state || state.build !== build) {
      state = { build: build, preferred: Object.create(null), taxonomy: null };
      window.__manganessAdapterStateV1 = state;
    }
    return state;
  }

  function adapterError(reason) {
    var error = new Error('MangaFire adapter incompatible: ' + reason);
    error.code = 'MANGAFIRE_ADAPTER_INCOMPATIBLE';
    return error;
  }

  function cloneParams(params) { return JSON.parse(JSON.stringify(params || {})); }

  function looksLikeAuthToken(value) {
    return typeof value === 'string' && value.length >= MIN_AUTH_TOKEN_LENGTH;
  }

  function extractAuthToken(params, baseline) {
    if (!params || typeof params !== 'object') return null;
    var keys = AUTH_PARAM_HINTS.concat(Object.keys(params));
    for (var i = 0; i < keys.length; i++) {
      if (/^(accept|accept-language|content-type|x-requested-with)$/i.test(keys[i])) continue;
      var value = params[keys[i]];
      if (looksLikeAuthToken(value) && (!baseline || baseline[keys[i]] !== value)) return value;
    }
    return null;
  }

  function ensureInterceptor(vmz) {
    var interceptor = null;
    var extend = capabilities(vmz).extend;
    if (typeof extend !== 'function') return null;
    extend.call(vmz, { interceptors: {
      request: { use: function(fn) { interceptor = fn; } },
      response: { use: function() {} }
    } });
    return interceptor;
  }

  function generateProtectionConfig(vmz, path, params) {
    var c = capabilities(vmz);
    try { var init = method(vmz, ['init']); if (init) init.call(vmz); } catch (ignore) {}
    var config = { url: path, method: 'get', params: cloneParams(params), headers: {} };
    function viaInterceptor() {
      var interceptor = ensureInterceptor(vmz);
      if (typeof interceptor !== 'function') throw adapterError('signer unavailable');
      return Promise.resolve(interceptor(config)).then(function(result) { return result || config; });
    }
    if (typeof c.token !== 'function') return Promise.resolve().then(viaInterceptor);
    return Promise.resolve().then(function() { return c.token.call(vmz, path, cloneParams(params)); })
      .then(function(token) {
        if (typeof token === 'string' && token.trim()) {
          var name = member(vmz, ['_TOKEN_PARAMETER']) || 'vrf';
          if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw adapterError('unknown token parameter');
          config.params[name] = token;
        } else if (token && typeof token === 'object' && (token.params || token.headers)) {
          config.params = Object.assign(config.params, token.params || {});
          config.headers = Object.assign(config.headers, token.headers || {});
        } else if (token && typeof token === 'object' && (token.vrf || token.token)) {
          config.params[token.vrf ? 'vrf' : 'token'] = token.vrf || token.token;
        } else {
          throw adapterError('Protection token empty');
        }
        return config;
      }).catch(function(error) {
        if (typeof c.extend !== 'function') throw error;
        return viaInterceptor();
      });
  }

  function generateProtectionToken(path, params) {
    var vmz = findProtectionModule();
    if (!vmz) return Promise.reject(adapterError('Protection module not loaded'));
    return generateProtectionConfig(vmz, path, params).then(function(config) {
      var token = extractAuthToken(config.params, params);
      if (!token) throw adapterError('Protection interceptor produced no auth token');
      return token;
    });
  }

  function appendCanonicalParams(usp, params) {
    Object.keys(params || {}).forEach(function(key) {
      var value = params[key];
      if (value == null) return;
      if (Array.isArray(value)) {
        value.forEach(function(item, index) { usp.append(key + '[' + index + ']', String(item)); });
      } else if (typeof value === 'object') {
        Object.keys(value).forEach(function(child) {
          if (value[child] != null) usp.append(key + '[' + child + ']', String(value[child]));
        });
      } else { usp.append(key, String(value)); }
    });
  }

  function parseBody(data) {
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) data = new TextDecoder().decode(data);
    if (typeof data === 'string') {
      try { return JSON.parse(data); } catch (e) {}
    }
    return data;
  }

  function challengeBody(data) {
    return typeof data === 'string' && /just a moment|cf-mitigated|cf-browser-verification|challenge-platform/i.test(data);
  }

  function tokenRejected(result) {
    if (result.status !== 400 && result.status !== 401 && result.status !== 403 && result.status !== 419) return false;
    var data = result.data;
    if (!data || typeof data !== 'object') return false;
    return /^(missing_token|invalid_token|token_expired|expired_token|token_mismatch)$/.test(data.code || '') ||
      /^(missing|invalid|expired) (protection |vrf )?token[.!]?$|^token (has )?expired[.!]?$/i.test(data.message || '');
  }

  function remaining(deadline) {
    var ms = deadline - Date.now();
    if (ms <= 0) throw new Error('MangaFire adapter request timed out');
    return Math.min(ms, 10000);
  }

  function withDeadline(promise, deadline) {
    return new Promise(function(resolve, reject) {
      var timer = setTimeout(function() { reject(new Error('MangaFire adapter request timed out')); }, Math.max(1, deadline - Date.now()));
      Promise.resolve(promise).then(function(value) {
        clearTimeout(timer);
        resolve(value);
      }, function(error) {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  function fetchV2Json(vmz, request, deadline) {
    deadline = deadline || Date.now() + ADAPTER_DEADLINE_MS;
    var c = capabilities(vmz);
    if (Array.isArray(request.params.genres) && request.params.genres.length) {
      var state = adapterState();
      if (!state.taxonomy || state.taxonomy.module !== vmz) {
        var taxonomy = { module: vmz, promise: null };
        taxonomy.promise = withDeadline(fetchV2Json(vmz, { path: '/filter-options', params: {} }, deadline), deadline)
          .then(function(result) {
            if (result.status !== 200 && state.taxonomy === taxonomy) state.taxonomy = null;
            return result;
          }, function(error) {
            if (state.taxonomy === taxonomy) state.taxonomy = null;
            throw error;
          });
        state.taxonomy = taxonomy;
      }
      return state.taxonomy.promise.then(function(result) {
        if (result.status !== 200 || challengeBody(result.data)) return result;
        var filters = result.data && (result.data.data || result.data);
        if (!filters || !Array.isArray(filters.genres)) {
          if (state.taxonomy && state.taxonomy.module === vmz) state.taxonomy = null;
          throw adapterError('taxonomy response');
        }
        var params = cloneParams(request.params);
        var requested = params.genres;
        delete params.genres;
        var groups = { genres: 'genres_in', themes: 'theme_ids', demographics: 'demographics' };
        requested.forEach(function(slug) {
          var found = false;
          Object.keys(groups).forEach(function(group) {
            (filters[group] || []).forEach(function(item) {
              var name = String(item.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
              if (found || name !== slug) return;
              var key = groups[group];
              if (!params[key]) params[key] = [];
              params[key].push(item.id);
              found = true;
            });
          });
          if (!found) throw new Error('MangaFire no longer supports genre: ' + slug);
        });
        return fetchV2Json(vmz, { path: request.path, params: params }, deadline);
      });
    }
    var client;
    try {
      client = c.axios.create({
        baseURL: '/api/v2', withCredentials: true,
        headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
      });
      if (!client || typeof client.get !== 'function' || typeof client.getUri !== 'function' ||
        !client.interceptors || !client.interceptors.request || !client.interceptors.response ||
        typeof client.interceptors.request.use !== 'function' || typeof client.interceptors.response.use !== 'function') {
        throw adapterError('client interface');
      }
    } catch (e) { throw adapterError('client interface'); }
    client.interceptors.request.use(function(config) {
      return Promise.resolve().then(function() {
        return Promise.resolve(c.sign.call(vmz, config, function(value) { return client.getUri(value); }))
          .then(function(signed) { return signed || config; });
      }).catch(function(error) {
        if (error && (error.response || /^(ERR_NETWORK|ECONNABORTED|ETIMEDOUT)$/.test(error.code || ''))) throw error;
        throw adapterError('request signer');
      });
    });
    client.interceptors.response.use(function(response) {
      if (response.status >= 200 && response.status < 300) {
        var plain = parseBody(response.data);
        // Upstream may remove encryption. Do not feed already-decoded JSON to a binary decoder.
        if (plain && typeof plain === 'object' && !(plain instanceof ArrayBuffer) && !ArrayBuffer.isView(plain)) {
          response.data = plain;
          return response;
        }
        if (challengeBody(plain)) { response.data = plain; return response; }
        return Promise.resolve().then(function() { return c.decode.call(vmz, response); })
          .then(function(decoded) {
            var result = decoded && typeof decoded.status === 'number' ? decoded : response;
            if (decoded && decoded !== response && result === response) response.data = decoded;
            result.data = parseBody(result.data);
            return result;
          })
          .catch(function() { throw adapterError('response decoder'); });
      }
      // Keep the site's clock/key synchronization on token-expiry responses, if available.
      var errorRead = null;
      if (typeof c.readError === 'function') {
        try {
          var ErrorType = member(c.axios, ['AxiosError']);
          var error = typeof ErrorType === 'function'
            ? new ErrorType('MangaFire HTTP error', null, response.config, null, response)
            : { response: response };
          errorRead = c.readError.call(vmz, error);
        } catch (ignore) {}
      }
      return Promise.resolve(errorRead).catch(function() {}).then(function() {
        response.data = parseBody(response.data);
        return response;
      });
    });
    return client.get(request.path, {
      params: cloneParams(request.params), timeout: remaining(deadline),
      validateStatus: function() { return true; }
    }).then(function(response) {
      var config = response.config || {};
      var token = extractAuthToken(config.params, request.params) || extractAuthToken(config.headers, {});
      return {
        status: response.status, data: response.data, apiVersion: 2,
        vrfAttached: !!token, vrfLength: token ? token.length : 0, protected: true,
        retryAfter: response.headers && response.headers['retry-after']
      };
    });
  }

  function fetchLegacyJson(vmz, path, params, deadline) {
    return generateProtectionConfig(vmz, path, params).catch(function() {
      throw adapterError('legacy signer');
    }).then(function(config) {
      var usp = new URLSearchParams();
      appendCanonicalParams(usp, config.params);
      var query = usp.toString();
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = controller ? setTimeout(function() { controller.abort(); }, remaining(deadline)) : null;
      var token = extractAuthToken(config.params, params) || extractAuthToken(config.headers, {});
      return fetch('/api' + path + (query ? '?' + query : ''), {
        credentials: 'include', signal: controller ? controller.signal : undefined,
        headers: Object.assign({ Accept: 'application/json, text/plain, */*', 'X-Requested-With': 'XMLHttpRequest' }, config.headers)
      }).then(function(response) {
        return response.text().then(function(text) {
          return {
            status: response.status, data: parseBody(text), apiVersion: 1,
            vrfAttached: !!token, vrfLength: token ? token.length : 0, protected: true,
            retryAfter: response.headers && response.headers.get('retry-after')
          };
        });
      }).finally(function() { if (timer) clearTimeout(timer); });
    });
  }

  function recognizableBody(path, value) {
    var list = path === '/titles' || path === '/top-titles' || path.slice(-9) === '/chapters';
    for (var depth = 0; depth < 4; depth++) {
      if (Array.isArray(value)) return list || path.indexOf('/chapters/') === 0;
      if (!value || typeof value !== 'object') return false;
      if (!list && path.indexOf('/chapters/') === 0 && (value.pages != null || value.images != null)) return true;
      if (!list && value.title && (value.id != null || value.hid != null)) return true;
      value = value.data != null ? value.data : value.items != null ? value.items : value.results;
    }
    return false;
  }

  function requestKind(path, params) {
    if (path === '/top-titles') return params && params.type === 'trending' ? 'trending' : 'latest';
    if (path === '/titles') return 'search';
    if (path.indexOf('/chapters/') === 0) return 'pages';
    return path.slice(-9) === '/chapters' ? 'chapters' : 'details';
  }

  function fetchProtectedJson(path, params, v2Request) {
    if (typeof path !== 'string' || path.charAt(0) !== '/' || path.indexOf('//') !== -1 ||
      /[?#\\\\]/.test(path) || path.split('/').some(function(part) { return part === '.' || part === '..'; })) {
      return Promise.reject(new Error('MangaFire API path must be same-origin'));
    }
    var state = adapterState();
    var kind = requestKind(path, params);
    var preferred = state.preferred[kind];
    var tried = [], attempts = 0, tokenRetried = false;
    var deadline = Date.now() + ADAPTER_DEADLINE_MS;
    var lastResult = null, lastError = null;
    var collection = path === '/titles' || path === '/top-titles';

    function choose() {
      // Rediscover on every recovery; a module can be replaced while a request is in flight.
      var ranked = collectProtectionCandidates();
      if (preferred) ranked.sort(function(a, b) {
        return (a.candidate === preferred.module ? -1 : b.candidate === preferred.module ? 1 : b.score - a.score);
      });
      for (var i = 0; i < ranked.length; i++) {
        var entry = ranked[i];
        var modern = isV2ProtectionModule(entry.candidate);
        var routes = [modern ? v2Request : { path: path, params: params || {} }];
        // Only a collection has a semantically safe alternate. Never turn a missing
        // title/chapter into a different resource or mask a legitimate 404.
        if (modern && kind === 'trending') routes.push({ path: '/titles', params: Object.assign({}, params, { type: undefined, days: undefined, sort: 'hot' }) });
        var order = preferred && preferred.module === entry.candidate && preferred.route === 1 ? [1, 0] : [0, 1];
        for (var j = 0; j < order.length; j++) {
          var index = order[j];
          if (!routes[index]) continue;
          if (tried.some(function(t) { return t.module === entry.candidate && t.route === index; })) continue;
          return { module: entry.candidate, modern: modern, route: index, request: routes[index] };
        }
      }
      return null;
    }

    async function run() {
      var retry = null;
      while (attempts < MAX_ADAPTER_ATTEMPTS) {
        var choice = retry || choose();
        retry = null;
        if (!choice) break;
        remaining(deadline);
        attempts++;
        tried.push(choice);
        var result;
        try {
          result = choice.modern
            ? await fetchV2Json(choice.module, choice.request, deadline)
            : await fetchLegacyJson(choice.module, path, params || {}, deadline);
        } catch (error) {
          if (!error || error.code !== 'MANGAFIRE_ADAPTER_INCOMPATIBLE') throw error;
          lastError = error;
          if (state.preferred[kind] && state.preferred[kind].module === choice.module) delete state.preferred[kind];
          preferred = null;
          continue;
        }

        // Challenges and ordinary HTTP failures belong to the existing bridge/backoff.
        if (challengeBody(result.data)) return result;
        if (result.status >= 200 && result.status < 300) {
          if (!recognizableBody(path, result.data)) {
            lastError = adapterError('unrecognized success envelope');
            preferred = null;
            continue;
          }
          state.preferred[kind] = { module: choice.module, route: choice.route };
          result.adapterAttempts = attempts;
          return result;
        }
        if (tokenRejected(result)) {
          if (!tokenRetried) {
            tokenRetried = true;
            retry = choice;
            if (state.taxonomy && state.taxonomy.module === choice.module) state.taxonomy = null;
          }
        } else if (!collection || (result.status !== 404 && result.status !== 405)) {
          return result;
        }
        lastResult = result;
      }
      if (lastResult) {
        lastResult.adapterFailure = true;
        lastResult.adapterAttempts = attempts;
        return lastResult;
      }
      throw lastError || adapterError('no compatible module');
    }
    return withDeadline(run(), deadline);
  }
`;
