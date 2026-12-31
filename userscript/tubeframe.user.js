// ==UserScript==
// @name         TubeFrame
// @namespace    https://github.com/Dabrogost/TubeFrame
// @version      0.1.4
// @description  Restores YouTube's classic embedded player UI, fixes direct top-frame /embed/* playback, and recovers embed-restricted videos.
// @author       Dabrogost
// @license      GPL-3.0-or-later
// @homepageURL  https://github.com/Dabrogost/TubeFrame
// @supportURL   https://github.com/Dabrogost/TubeFrame/issues
// @downloadURL  https://raw.githubusercontent.com/Dabrogost/TubeFrame/main/userscript/tubeframe.user.js
// @updateURL    https://raw.githubusercontent.com/Dabrogost/TubeFrame/main/userscript/tubeframe.user.js
// @match        https://www.youtube.com/embed/*
// @match        https://www.youtube-nocookie.com/embed/*
// @run-at       document-start
// @grant        none
// ==/UserScript==
// Copyright (C) 2026 Dabrogost
// SPDX-License-Identifier: GPL-3.0-or-later

(() => {
  'use strict';

  if (!location.pathname.startsWith('/embed/')) return;

  const HOOK_GUARD = Symbol('tubeframe_installed');
  const YTCFG_GUARD = Symbol('tubeframe_ytcfg_wrapped');
  const WRITE_EMBED_GUARD = Symbol('tubeframe_write_embed_wrapped');
  const NODE_HOOK_GUARD = Symbol('tubeframe_node_hooked');

  if (window[HOOK_GUARD]) return;
  window[HOOK_GUARD] = true;

  const malformedMatch = location.pathname.match(/^\/embed\/([A-Za-z0-9_-]{11})&(.*)$/);
  if (malformedMatch) {
    const extra = malformedMatch[2];
    const existing = location.search ? location.search.slice(1) : '';
    const merged = [extra, existing].filter(Boolean).join('&');
    if (typeof location.replace === 'function') {
      location.replace(`/embed/${malformedMatch[1]}${merged ? `?${merged}` : ''}${location.hash || ''}`);
    }
    return;
  }

  const EMBED_BUNDLE_RE = /\/player_embed_es6(?:_tcl)?\.vflset\//;
  const CLASSIC_BUNDLE_SEG = '/player_es6.vflset/';
  const RECOVERABLE_STATUSES = new Set(['UNPLAYABLE', 'ERROR']);
  const EMC3DS_SCRIPT_RE = /\/s\/_\/ytembeds\/_\/js\/.*\/exm=/;
  const EMC3DS_CSS_RE = /\/s\/_\/ytembeds\/_\/ss\//;
  const MINIMAL_FLAG_OVERRIDES = Object.freeze({
    delhi_modern_web_player: 'false',
    delhi_modern_web_player_icons: 'false'
  });

  const restrictedVideoIds = new Set();
  const rawPathId = location.pathname.match(/^\/embed\/([^/?#]+)/)?.[1] || '';
  const currentVideoId = rawPathId === 'videoseries' ? '' : rawPathId;
  let bundleSwapped = false;
  let classicUiSuppressed = false;

  // Defense-in-depth hide for the EMC3DS overlay container.
  function injectOverlayHideStyle() {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(
        '#player-controls.ytPlayerControlsContainerHost { display: none !important; pointer-events: none !important; }'
      );
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      return true;
    } catch {
      return false;
    }
  }

  // Block lazy-loaded EMC3DS UI script chunks (/exm=) before they download.
  function isBlockedEmc3dsScript(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
    if (tag !== 'SCRIPT') return false;
    const src = (typeof node.getAttribute === 'function' ? node.getAttribute('src') : null) || node.src || '';
    return typeof src === 'string' && EMC3DS_SCRIPT_RE.test(src);
  }

  // Disable and remove EMC3DS stylesheets (<link name="embed-ui"> / ytembeds/_/ss/).
  function disableEmc3dsLink(node) {
    if (!node || node.nodeType !== 1) return;
    const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
    if (tag === 'LINK') {
      const name = typeof node.getAttribute === 'function' ? node.getAttribute('name') : null;
      const href = (typeof node.getAttribute === 'function' ? node.getAttribute('href') : null) || node.href || '';
      if (name === 'embed-ui' || (typeof href === 'string' && EMC3DS_CSS_RE.test(href))) {
        node.disabled = true;
        if (typeof node.remove === 'function') {
          node.remove();
        }
      }
      return;
    }
    if (typeof node.querySelectorAll === 'function') {
      for (const link of node.querySelectorAll('link')) {
        disableEmc3dsLink(link);
      }
    }
  }

  // Only suppress the new EMC3DS UI after jsUrl/trustedJsUrl has actually swapped.
  function enableClassicUiSuppression() {
    if (classicUiSuppressed) return;
    classicUiSuppressed = true;

    if (!injectOverlayHideStyle() && typeof document.addEventListener === 'function') {
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          injectOverlayHideStyle();
        },
        { once: true }
      );
    }

    if (typeof Node === 'function' && Node.prototype && !Node.prototype[NODE_HOOK_GUARD]) {
      Node.prototype[NODE_HOOK_GUARD] = true;
      const origAppendChild = Node.prototype.appendChild;
      const origInsertBefore = Node.prototype.insertBefore;

      if (typeof origAppendChild === 'function') {
        Node.prototype.appendChild = function appendChild(node) {
          if (isBlockedEmc3dsScript(node)) return node;
          return origAppendChild.call(this, node);
        };
      }

      if (typeof origInsertBefore === 'function') {
        Node.prototype.insertBefore = function insertBefore(node, ref) {
          if (isBlockedEmc3dsScript(node)) return node;
          return origInsertBefore.call(this, node, ref);
        };
      }
    }

    if (typeof document.querySelectorAll === 'function') {
      for (const link of document.querySelectorAll('link')) {
        disableEmc3dsLink(link);
      }
    }

    if (typeof MutationObserver === 'function') {
      const target = document.documentElement || document;
      const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const added of mutation.addedNodes) {
            disableEmc3dsLink(added);
          }
        }
      });
      observer.observe(target, { childList: true, subtree: true });
      if (typeof window.addEventListener === 'function') {
        window.addEventListener(
          'load',
          () => {
            observer.disconnect();
          },
          { once: true }
        );
      }
    }
  }

  // Let m=root,base.js natively load our rewritten player_es6.vflset URL on writeEmbed().
  let playerSwapped = false;
  function wrapWriteEmbed(fn) {
    if (typeof fn !== 'function' || fn[WRITE_EMBED_GUARD]) return fn;
    const wrapped = function (...args) {
      if (bundleSwapped && !playerSwapped) {
        playerSwapped = true;
        try {
          const app = window.yt?.player?.Application;
          if (app && typeof app === 'object') {
            delete app.create;
            delete app.createAlternate;
          }
        } catch {
          // Proceed even if Application is sealed or inaccessible.
        }
      }
      return fn.apply(this, args);
    };
    wrapped[WRITE_EMBED_GUARD] = true;
    return wrapped;
  }

  let writeEmbedRef = typeof window.writeEmbed === 'function' ? wrapWriteEmbed(window.writeEmbed) : undefined;
  if (writeEmbedRef) {
    window.writeEmbed = writeEmbedRef;
  } else {
    try {
      Object.defineProperty(window, 'writeEmbed', {
        configurable: true,
        enumerable: true,
        get() {
          return writeEmbedRef;
        },
        set(val) {
          writeEmbedRef = wrapWriteEmbed(val);
        }
      });
    } catch {
      // Property may already be non-configurable in unusual environments.
    }
  }

  function patchSerializedFlags(serialized) {
    const flags = new Map();
    for (const part of serialized.split('&')) {
      if (!part) continue;
      const eq = part.indexOf('=');
      if (eq === -1) {
        flags.set(part, '');
      } else {
        flags.set(part.slice(0, eq), part.slice(eq + 1));
      }
    }
    for (const [key, value] of Object.entries(MINIMAL_FLAG_OVERRIDES)) {
      flags.set(key, value);
    }
    const out = [];
    for (const [key, value] of flags.entries()) {
      out.push(`${key}=${value}`);
    }
    return out.join('&');
  }

  function isPlayerAlreadyBooted() {
    try {
      // Embed bootstrap scripts are parser-blocking: once parsing ends,
      // writeEmbed() has already run and the bundle can't be swapped.
      if (typeof document.readyState === 'string' && document.readyState !== 'loading') {
        return true;
      }
      if (typeof document.getElementById === 'function' && document.getElementById('movie_player')) {
        return true;
      }
      if (
        typeof document.querySelector === 'function' &&
        document.querySelector('.html5-video-player, #player-controls.ytPlayerControlsContainerHost')
      ) {
        return true;
      }
    } catch {
      // Ignore DOM query errors in restricted environments.
    }
    return false;
  }

  function patchWebPlayerContextConfigs(configs) {
    const wpcc = configs?.WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER;
    if (!wpcc || typeof wpcc !== 'object') return;
    if (!bundleSwapped && isPlayerAlreadyBooted()) return;

    let changed = false;
    if (typeof wpcc.jsUrl === 'string') {
      const nextJsUrl = wpcc.jsUrl.replace(EMBED_BUNDLE_RE, CLASSIC_BUNDLE_SEG);
      if (nextJsUrl !== wpcc.jsUrl) {
        wpcc.jsUrl = nextJsUrl;
        changed = true;
      }
    }
    const trustedJsUrl = wpcc.trustedJsUrl?.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;
    if (typeof trustedJsUrl === 'string') {
      const nextTrustedJsUrl = trustedJsUrl.replace(EMBED_BUNDLE_RE, CLASSIC_BUNDLE_SEG);
      if (nextTrustedJsUrl !== trustedJsUrl) {
        wpcc.trustedJsUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue = nextTrustedJsUrl;
        changed = true;
      }
    }

    if (!changed) return;

    bundleSwapped = true;
    enableClassicUiSuppression();
    wpcc.embedsEnableEmc3ds = false;
    wpcc.disableOrganicUi = false;
    if (typeof wpcc.serializedExperimentFlags === 'string') {
      wpcc.serializedExperimentFlags = patchSerializedFlags(wpcc.serializedExperimentFlags);
    }
  }

  function patchPlayerVars(playerVars, fallbackVideoId) {
    if (!playerVars || typeof playerVars !== 'object') return;

    const rawVid = playerVars.video_id || fallbackVideoId || currentVideoId;
    const vid = rawVid === 'videoseries' ? '' : rawVid;
    if (typeof playerVars.embedded_player_response !== 'string') return;

    let epr;
    try {
      epr = JSON.parse(playerVars.embedded_player_response);
    } catch {
      return;
    }

    const status = epr?.previewPlayabilityStatus?.status;
    if (!RECOVERABLE_STATUSES.has(status)) return;

    if (vid) {
      restrictedVideoIds.add(vid);
    }

    epr.previewPlayabilityStatus = {
      status: 'OK',
      playableInEmbed: true
    };

    if (!epr.embedPreview && vid) {
      epr.embedPreview = {
        thumbnailPreviewRenderer: {
          defaultThumbnail: {
            thumbnails: [
              {
                url: `https://i.ytimg.com/vi/${encodeURIComponent(vid)}/hqdefault.jpg`,
                width: 480,
                height: 360
              }
            ]
          }
        }
      };
    }

    playerVars.embedded_player_response = JSON.stringify(epr);
  }

  function patchConfigObject(obj) {
    if (!obj || typeof obj !== 'object') return;
    if ('WEB_PLAYER_CONTEXT_CONFIGS' in obj) {
      patchWebPlayerContextConfigs(obj.WEB_PLAYER_CONTEXT_CONFIGS);
    }
    if ('PLAYER_VARS' in obj) {
      patchPlayerVars(obj.PLAYER_VARS, obj.VIDEO_ID);
    }
  }

  function wrapYtcfg(obj) {
    if (!obj || typeof obj !== 'object' || obj[YTCFG_GUARD]) return obj;
    obj[YTCFG_GUARD] = true;

    const patchExisting = () => {
      try {
        if (obj.data_ && typeof obj.data_ === 'object') {
          patchConfigObject(obj.data_);
        }
        if (typeof obj.d === 'function') {
          const data = obj.d();
          if (data && typeof data === 'object' && data !== obj.data_) {
            patchConfigObject(data);
          }
        }
      } catch {
        // Leave existing config untouched if inaccessible.
      }
    };

    const hookSet = (fn) => {
      if (typeof fn !== 'function' || fn[YTCFG_GUARD]) return fn;
      const wrapped = function (...args) {
        try {
          if (args.length > 1) {
            const [key, val] = args;
            if (key === 'WEB_PLAYER_CONTEXT_CONFIGS') {
              patchWebPlayerContextConfigs(val);
            } else if (key === 'PLAYER_VARS') {
              const fallbackVid = typeof obj.get === 'function' ? obj.get('VIDEO_ID') : undefined;
              patchPlayerVars(val, fallbackVid);
            }
          } else if (args[0] && typeof args[0] === 'object') {
            patchConfigObject(args[0]);
          }
        } catch {
          // Never block YouTube's config initialization.
        }
        return fn.apply(this, args);
      };
      wrapped[YTCFG_GUARD] = true;
      return wrapped;
    };

    if (typeof obj.set === 'function') {
      obj.set = hookSet(obj.set);
    }

    patchExisting();
    return obj;
  }

  let ytcfgRef = window.ytcfg ? wrapYtcfg(window.ytcfg) : undefined;
  if (!ytcfgRef) {
    try {
      Object.defineProperty(window, 'ytcfg', {
        configurable: true,
        enumerable: true,
        get() {
          return ytcfgRef;
        },
        set(val) {
          ytcfgRef = wrapYtcfg(val);
        }
      });
    } catch {
      // Property may already be non-configurable in unusual environments.
    }
  }

  // Gzip-aware window.fetch hook for /youtubei/v1/player restricted-video recovery.
  const nativeFetch = window.fetch;
  if (typeof nativeFetch !== 'function') return;

  function rewriteCrossOriginResolveUrl(rawUrl) {
    try {
      const pageOrigin = new URL(location.href).origin;
      const parsed = new URL(rawUrl, location.href);
      if (
        parsed.pathname === '/youtubei/v1/navigation/resolve_url' &&
        parsed.origin !== pageOrigin &&
        (parsed.hostname === 'www.youtube.com' || parsed.hostname === 'www.youtube-nocookie.com')
      ) {
        return `${pageOrigin}${parsed.pathname}${parsed.search}`;
      }
    } catch {
      // Leave URL unchanged if unparseable.
    }
    return null;
  }

  function isPlayerApiUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl, location.href);
      return parsed.pathname === '/youtubei/v1/player';
    } catch {
      return false;
    }
  }

  function isRequestInstance(value) {
    return typeof Request === 'function' && value instanceof Request;
  }

  async function readBodyAsBytes(body, requestObj) {
    if (body == null) {
      if (requestObj) {
        const buf = await requestObj.clone().arrayBuffer();
        return new Uint8Array(buf);
      }
      return null;
    }
    if (typeof body === 'string') {
      return new TextEncoder().encode(body);
    }
    if (body instanceof ArrayBuffer) {
      return new Uint8Array(body);
    }
    if (ArrayBuffer.isView(body)) {
      return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    }
    if (typeof Blob === 'function' && body instanceof Blob) {
      const buf = await body.arrayBuffer();
      return new Uint8Array(buf);
    }
    return null;
  }

  async function decodeJsonBody(bytes, contentEncoding) {
    if (!bytes || bytes.byteLength === 0) return null;
    const isGzip =
      (typeof contentEncoding === 'string' && contentEncoding.toLowerCase().includes('gzip')) ||
      (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);

    let text;
    if (isGzip) {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      text = await new Response(stream).text();
    } else {
      text = new TextDecoder().decode(bytes);
    }
    return JSON.parse(text);
  }

  function serializePayload(obj) {
    const parts = [];
    for (const [key, value] of Object.entries(obj)) {
      if (value === undefined || typeof value === 'function' || typeof value === 'symbol') continue;
      const encoded = JSON.stringify(value);
      if (encoded === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${encoded}`);
    }
    return `{${parts.join(',')}}`;
  }

  function buildWatchCompatibleRequest(origInput, origInit, payload) {
    const isReq = isRequestInstance(origInput);
    const url = isReq ? origInput.url : String(origInput);
    const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(payload.videoId)}`;

    const watchPayload = {
      ...payload
    };
    if (watchPayload.params === '8AUB' || watchPayload.params === 'eAFgAQ') {
      delete watchPayload.params;
    }
    if (payload.context && typeof payload.context === 'object') {
      const nextContext = { ...payload.context };
      if (payload.context.client && typeof payload.context.client === 'object') {
        nextContext.client = {
          ...payload.context.client,
          clientName: 'WEB',
          clientScreen: 'WATCH',
          originalUrl: watchUrl
        };
      }
      delete nextContext.thirdParty;
      watchPayload.context = nextContext;
    }

    delete watchPayload.serializedThirdPartyEmbedConfig;

    if (payload.playbackContext && typeof payload.playbackContext === 'object') {
      const nextPlaybackCtx = { ...payload.playbackContext };
      if (nextPlaybackCtx.params === '8AUB' || nextPlaybackCtx.params === 'eAFgAQ') {
        delete nextPlaybackCtx.params;
      }
      if (
        payload.playbackContext.contentPlaybackContext &&
        typeof payload.playbackContext.contentPlaybackContext === 'object'
      ) {
        const nextContentCtx = {
          ...payload.playbackContext.contentPlaybackContext,
          referer: watchUrl
        };
        delete nextContentCtx.encryptedHostFlags;
        delete nextContentCtx.ancestorOrigins;
        nextPlaybackCtx.contentPlaybackContext = nextContentCtx;
      }
      watchPayload.playbackContext = nextPlaybackCtx;
    }

    const baseHeaders = origInit?.headers ?? (isReq ? origInput.headers : undefined);
    const headers = new Headers(baseHeaders);
    headers.set('X-YouTube-Client-Name', '1');
    headers.delete('Content-Encoding');
    headers.set('Content-Type', 'application/json');

    const init = {
      method: 'POST',
      headers,
      body: serializePayload(watchPayload)
    };

    const preservedKeys = [
      'credentials',
      'mode',
      'cache',
      'redirect',
      'referrerPolicy',
      'integrity',
      'keepalive',
      'signal'
    ];
    for (const key of preservedKeys) {
      const value = origInit && key in origInit ? origInit[key] : isReq ? origInput[key] : undefined;
      if (value !== undefined) {
        init[key] = value;
      }
    }

    return { url, init };
  }

  window.fetch = async function patchedFetch(input, init) {
    const isReq = isRequestInstance(input);
    const url = isReq ? input.url : String(input);
    const method = (init?.method || (isReq ? input.method : 'GET')).toUpperCase();

    const sameOriginResolveUrl = rewriteCrossOriginResolveUrl(url);
    if (sameOriginResolveUrl) {
      if (isReq) {
        const nextInit = { ...(init || {}) };
        const preserved = [
          'method',
          'headers',
          'credentials',
          'mode',
          'cache',
          'redirect',
          'referrerPolicy',
          'integrity',
          'keepalive',
          'signal'
        ];
        for (const key of preserved) {
          if (!(key in nextInit) && input[key] !== undefined) {
            nextInit[key] = input[key];
          }
        }
        if (!('body' in nextInit) && method !== 'GET' && method !== 'HEAD') {
          nextInit.body = await input.clone().arrayBuffer();
        }
        return nativeFetch.call(this, sameOriginResolveUrl, nextInit);
      }
      return nativeFetch.call(this, sameOriginResolveUrl, init);
    }

    if (method !== 'POST' || !isPlayerApiUrl(url)) {
      return nativeFetch.call(this, input, init);
    }

    let payload = null;
    try {
      const headers = new Headers(init?.headers ?? (isReq ? input.headers : undefined));
      const bytes = await readBodyAsBytes(init?.body, isReq ? input : null);
      payload = await decodeJsonBody(bytes, headers.get('Content-Encoding'));
    } catch {
      return nativeFetch.call(this, input, init);
    }

    if (!payload || typeof payload !== 'object' || typeof payload.videoId !== 'string') {
      return nativeFetch.call(this, input, init);
    }

    if (restrictedVideoIds.has(payload.videoId)) {
      const watchReq = buildWatchCompatibleRequest(input, init, payload);
      return nativeFetch.call(this, watchReq.url, watchReq.init);
    }

    const response = await nativeFetch.call(this, input, init);
    try {
      const data = await response.clone().json();
      if (RECOVERABLE_STATUSES.has(data?.playabilityStatus?.status)) {
        restrictedVideoIds.add(payload.videoId);
        const watchReq = buildWatchCompatibleRequest(input, init, payload);
        return await nativeFetch.call(this, watchReq.url, watchReq.init);
      }
    } catch {
      // Return original response if cloning/parsing fails.
    }
    return response;
  };
})();
