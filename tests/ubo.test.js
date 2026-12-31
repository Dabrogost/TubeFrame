import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILTER_LIST = fs.readFileSync(path.join(ROOT, 'ubo', 'tubeframe.txt'), 'utf8');
const SCRIPTLET_SOURCE = fs.readFileSync(path.join(ROOT, 'ubo', 'tubeframe-scriptlet.js'), 'utf8');

function extractScriptletBody(text) {
  const normalized = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const lines = normalized.split('\n');
  const headerRe = /^([a-z0-9][a-z0-9._-]{0,127})\s+((?:application|text)\/(?:x-)?(?:javascript|ecmascript))$/i;
  let i = 0;
  while (i < lines.length && lines[i].startsWith('!')) i++;
  assert.ok(i < lines.length && headerRe.test(lines[i]), 'Expected uBO/Chroma resource header line after ! comments');
  return {
    lines,
    headerIndex: i,
    header: lines[i],
    body: lines.slice(i + 1).join('\n')
  };
}

const SCRIPTLET_BODY = extractScriptletBody(SCRIPTLET_SOURCE).body;

function uboPatternToRegExp(filterLine) {
  const [rawPattern] = filterLine.split('$');
  let pattern = rawPattern;
  let anchored = false;
  if (pattern.startsWith('||')) {
    anchored = true;
    pattern = pattern.slice(2);
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(anchored ? `^https?://(?:[^/]+\\.)?${escaped}` : escaped);
}

function createHarness({
  href,
  pathname,
  initialLinks = [],
  preExistingYtcfg = null,
  readyState = 'loading',
  moviePlayerPresent = false,
  querySelectorMatch = false
}) {
  const calls = [];
  const appended = [];
  const inserted = [];
  let adopted = [];
  let observerCb = null;
  let observerDisconnected = false;
  const winListeners = new Map();

  class MockCSSStyleSheet {
    replaceSync(text) {
      this.cssText = text;
    }
  }

  class MockNode {}
  MockNode.prototype.appendChild = function appendChild(node) {
    appended.push(node);
    return node;
  };
  MockNode.prototype.insertBefore = function insertBefore(node, ref) {
    inserted.push({ node, ref });
    return node;
  };

  class MockMutationObserver {
    constructor(cb) {
      observerCb = cb;
    }
    observe() {}
    disconnect() {
      observerDisconnected = true;
    }
  }

  const origAppendChild = MockNode.prototype.appendChild;
  const origInsertBefore = MockNode.prototype.insertBefore;

  const originalFetch = async (input, init) => {
    const isReq = input instanceof Request;
    const url = isReq ? input.url : String(input);
    const method = (init?.method || (isReq ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(init?.headers ?? (isReq ? input.headers : undefined));
    const bodyText = typeof init?.body === 'string' ? init.body : null;
    calls.push({ url, method, headers: Object.fromEntries(headers.entries()), bodyText });
    return new Response(JSON.stringify({ playabilityStatus: { status: 'OK' } }), { status: 200 });
  };

  const mockDocument = {
    documentElement: {},
    readyState,
    get adoptedStyleSheets() {
      return adopted;
    },
    set adoptedStyleSheets(value) {
      adopted = value;
    },
    addEventListener() {},
    getElementById(id) {
      return id === 'movie_player' && moviePlayerPresent ? { id: 'movie_player' } : null;
    },
    querySelector(selector) {
      return querySelectorMatch && selector.includes('html5-video-player') ? { matched: true } : null;
    },
    querySelectorAll(selector) {
      return selector === 'link' ? initialLinks : [];
    }
  };

  const mockWindow = {
    fetch: originalFetch,
    addEventListener(type, cb) {
      winListeners.set(type, cb);
    }
  };

  if (preExistingYtcfg) {
    mockWindow.ytcfg = preExistingYtcfg;
  }

  const context = {
    window: mockWindow,
    document: mockDocument,
    location: { href, pathname },
    Node: MockNode,
    MutationObserver: MockMutationObserver,
    CSSStyleSheet: MockCSSStyleSheet,
    URL,
    Headers,
    Request,
    Response,
    Blob,
    TextEncoder,
    TextDecoder,
    DecompressionStream,
    Uint8Array,
    ArrayBuffer,
    Map,
    Set,
    Object,
    Symbol,
    JSON,
    encodeURIComponent
  };

  vm.createContext(context);
  vm.runInContext(SCRIPTLET_BODY, context);

  return {
    mockWindow,
    MockNode,
    origAppendChild,
    origInsertBefore,
    originalFetch,
    calls,
    appended,
    inserted,
    winListeners,
    getAdopted: () => adopted,
    triggerMutations: (mutations) => observerCb?.(mutations),
    isObserverDisconnected: () => observerDisconnected
  };
}

function makeLink({ name = null, href = '' }) {
  let removed = false;
  return {
    nodeType: 1,
    tagName: 'LINK',
    href,
    disabled: false,
    getAttribute(attr) {
      if (attr === 'name') return name;
      if (attr === 'href') return href;
      return null;
    },
    remove() {
      removed = true;
    },
    isRemoved: () => removed
  };
}

function makeYtcfg() {
  return {
    data_: {},
    d() {
      return this.data_;
    },
    get(k, o) {
      return k in this.d() ? this.d()[k] : o;
    },
    set(...args) {
      if (args.length > 1) this.d()[args[0]] = args[1];
      else Object.assign(this.d(), args[0]);
    }
  };
}

test('ubo/tubeframe-scriptlet.js uses valid uBO/Chroma resource header with zero blank lines', () => {
  const { lines, headerIndex, header, body } = extractScriptletBody(SCRIPTLET_SOURCE);
  assert.ok(headerIndex > 0, 'Expected ! comment lines before resource header');
  assert.equal(header, 'tubeframe.js text/javascript');
  assert.equal(
    lines.some((line) => line.trim() === ''),
    false,
    'uBO resourcesFromString stops at blank lines; resource file must have zero internal blank lines'
  );
  assert.doesNotThrow(() => new vm.Script(body), 'Extracted scriptlet body must compile as valid JavaScript');
});

test('ubo/tubeframe.txt includes only the 3 safe active rules and matches real capture URLs', () => {
  const activeLines = FILTER_LIST.split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('!'));

  assert.equal(activeLines.length, 3);
  assert.ok(activeLines.includes('youtube.com,youtube-nocookie.com##+js(tubeframe)'));
  assert.equal(
    activeLines.some((l) => l.includes('ytembeds') || l.includes('player-controls')),
    false,
    'Must not unconditionally block/hide EMC3DS UI in static filter rules'
  );

  const noopLines = activeLines.filter((l) => l.includes('$script,redirect=noopjs'));
  assert.equal(noopLines.length, 2);

  const noopRes = noopLines.map(uboPatternToRegExp);
  const noopMatches = [
    'https://www.youtube.com/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js',
    'https://www.youtube-nocookie.com/s/player/e03ac44d/player_embed_es6_tcl.vflset/en_US/base.js'
  ];
  for (const url of noopMatches) {
    assert.ok(noopRes.some((re) => re.test(url)), `Expected noopjs redirect for ${url}`);
  }
  const classicUrl = 'https://www.youtube-nocookie.com/s/player/e03ac44d/player_es6.vflset/en_US/base.js';
  assert.equal(noopRes.some((re) => re.test(classicUrl)), false, 'Classic player_es6 must not be noop-redirected');
});

test('scriptlet is a complete no-op on non-/embed/ paths such as /watch', () => {
  const { mockWindow, originalFetch, getAdopted } = createHarness({
    href: 'https://www.youtube.com/watch?v=HTYEDki1He0',
    pathname: '/watch'
  });

  assert.equal(mockWindow.fetch, originalFetch, 'window.fetch must not be wrapped on /watch');
  assert.equal(Object.getOwnPropertyDescriptor(mockWindow, 'ytcfg'), undefined, 'ytcfg getter/setter must not be installed on /watch');
  assert.equal(getAdopted().length, 0, 'adoptedStyleSheets must not be modified on /watch');
});

test('scriptlet recovers top-frame Error 153 on /embed/jNQXAC9IVRw and guards /embed/videoseries', async () => {
  const { mockWindow, calls, getAdopted } = createHarness({
    href: 'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw',
    pathname: '/embed/jNQXAC9IVRw'
  });

  assert.equal(getAdopted().length, 0);

  mockWindow.ytcfg = makeYtcfg();
  mockWindow.ytcfg.set({
    VIDEO_ID: 'jNQXAC9IVRw',
    WEB_PLAYER_CONTEXT_CONFIGS: {
      WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER: {
        embedsEnableEmc3ds: true,
        disableOrganicUi: true,
        jsUrl: '/s/player/e03ac44d/player_embed_es6_tcl.vflset/en_US/base.js',
        trustedJsUrl: {
          privateDoNotAccessOrElseTrustedResourceUrlWrappedValue:
            '/s/player/e03ac44d/player_embed_es6_tcl.vflset/en_US/base.js'
        },
        serializedExperimentFlags: 'keep=1&delhi_modern_web_player=true'
      }
    },
    PLAYER_VARS: {
      video_id: 'jNQXAC9IVRw',
      embedded_player_response: JSON.stringify({
        previewPlayabilityStatus: { status: 'ERROR', reason: 'Error 153' }
      })
    }
  });

  assert.equal(getAdopted().length, 1);

  const wpcc = mockWindow.ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS').WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER;
  assert.equal(wpcc.embedsEnableEmc3ds, false);
  assert.equal(wpcc.disableOrganicUi, false);
  assert.equal(wpcc.jsUrl, '/s/player/e03ac44d/player_es6.vflset/en_US/base.js');
  assert.equal(
    wpcc.trustedJsUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue,
    '/s/player/e03ac44d/player_es6.vflset/en_US/base.js'
  );
  assert.equal(
    wpcc.serializedExperimentFlags,
    'keep=1&delhi_modern_web_player=false&delhi_modern_web_player_icons=false'
  );

  const epr = JSON.parse(mockWindow.ytcfg.get('PLAYER_VARS').embedded_player_response);
  assert.deepEqual(epr.previewPlayabilityStatus, { status: 'OK', playableInEmbed: true });
  assert.equal(
    epr.embedPreview.thumbnailPreviewRenderer.defaultThumbnail.thumbnails[0].url,
    'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg'
  );

  const payload = {
    videoId: 'jNQXAC9IVRw',
    serializedThirdPartyEmbedConfig: '{}',
    serviceIntegrityDimensions: { poToken: 'LIVE_PO_TOKEN==' },
    context: {
      client: {
        clientName: 'WEB_EMBEDDED_PLAYER',
        originalUrl: 'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw'
      },
      thirdParty: { embedUrl: 'https://example.com/' }
    },
    playbackContext: {
      contentPlaybackContext: {
        referer: 'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw',
        signatureTimestamp: 20802,
        ancestorOrigins: ['https://example.com'],
        encryptedHostFlags: 'HOST_FLAGS'
      }
    }
  };

  await mockWindow.fetch('https://www.youtube-nocookie.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'Content-Encoding': 'gzip', 'X-YouTube-Client-Name': '56' },
    body: new Uint8Array(zlib.gzipSync(JSON.stringify(payload)))
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers['x-youtube-client-name'], '1');
  const sent = JSON.parse(calls[0].bodyText);
  assert.equal(sent.contentCheckOk, undefined);
  assert.equal(sent.racyCheckOk, undefined);
  assert.equal(sent.context.client.clientName, 'WEB');
  assert.equal(sent.context.client.clientScreen, 'WATCH');
  assert.equal(sent.params, undefined);
  assert.equal(sent.playbackContext.params, undefined);
  assert.equal(sent.context.thirdParty, undefined);
  assert.equal(sent.playbackContext.contentPlaybackContext.encryptedHostFlags, undefined);
  assert.equal(sent.playbackContext.contentPlaybackContext.ancestorOrigins, undefined);
  assert.equal(sent.playbackContext.contentPlaybackContext.signatureTimestamp, 20802);
  assert.equal(sent.serviceIntegrityDimensions.poToken, 'LIVE_PO_TOKEN==');

  // Playlist videoseries guard
  const playlist = createHarness({
    href: 'https://www.youtube.com/embed/videoseries?list=PL123',
    pathname: '/embed/videoseries'
  });
  playlist.mockWindow.ytcfg = makeYtcfg();
  playlist.mockWindow.ytcfg.set({
    PLAYER_VARS: {
      video_id: 'videoseries',
      embedded_player_response: JSON.stringify({
        previewPlayabilityStatus: { status: 'UNPLAYABLE', reason: 'Video unavailable' }
      })
    }
  });
  const pepr = JSON.parse(playlist.mockWindow.ytcfg.get('PLAYER_VARS').embedded_player_response);
  assert.equal(pepr.embedPreview, undefined);
  await playlist.mockWindow.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'X-YouTube-Client-Name': '56', 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId: 'videoseries', context: { client: { clientName: 'WEB_EMBEDDED_PLAYER' } } })
  });
  assert.equal(playlist.calls[0].headers['x-youtube-client-name'], '56');
});

test('scriptlet repairs malformed /embed/<id>&... URLs and rewrites cross-origin resolve_url', async () => {
  let replaced = null;
  const origFetch = async () => new Response('{}');
  const malformedWindow = { fetch: origFetch };
  const malformedCtx = {
    window: malformedWindow,
    document: { adoptedStyleSheets: [], addEventListener() {} },
    location: {
      href: 'https://www.youtube.com/embed/_TACvHnbng8&t',
      pathname: '/embed/_TACvHnbng8&t',
      search: '',
      hash: '',
      replace(u) {
        replaced = u;
      }
    },
    CSSStyleSheet: class {
      replaceSync() {}
    },
    URL,
    Headers,
    Request,
    Response,
    Blob,
    TextEncoder,
    TextDecoder,
    DecompressionStream,
    Uint8Array,
    ArrayBuffer,
    Map,
    Set,
    Object,
    Symbol,
    JSON,
    encodeURIComponent
  };
  vm.createContext(malformedCtx);
  vm.runInContext(SCRIPTLET_BODY, malformedCtx);
  assert.equal(replaced, '/embed/_TACvHnbng8?t');
  assert.equal(malformedWindow.fetch, origFetch);

  const { mockWindow, calls } = createHarness({
    href: 'https://www.youtube-nocookie.com/embed/HTYEDki1He0',
    pathname: '/embed/HTYEDki1He0'
  });
  await mockWindow.fetch('https://www.youtube.com/youtubei/v1/navigation/resolve_url?prettyPrint=false', {
    method: 'POST',
    body: '{}'
  });
  assert.equal(calls[0].url, 'https://www.youtube-nocookie.com/youtubei/v1/navigation/resolve_url?prettyPrint=false');

  // Verify renamed bundle does not strip EMC3DS UI, flags, scripts, links, or writeEmbed
  const initialEmbedCss = makeLink({ name: 'embed-ui', href: '/s/other/styles.css' });
  const renamed = createHarness({
    href: 'https://www.youtube.com/embed/jNQXAC9IVRw',
    pathname: '/embed/jNQXAC9IVRw',
    initialLinks: [initialEmbedCss]
  });
  renamed.mockWindow.ytcfg = makeYtcfg();
  renamed.mockWindow.ytcfg.set({
    WEB_PLAYER_CONTEXT_CONFIGS: {
      WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER: {
        embedsEnableEmc3ds: true,
        disableOrganicUi: true,
        jsUrl: '/s/player/e03ac44d/player_embed_v2.vflset/en_US/base.js',
        trustedJsUrl: {
          privateDoNotAccessOrElseTrustedResourceUrlWrappedValue:
            '/s/player/e03ac44d/player_embed_v2.vflset/en_US/base.js'
        },
        serializedExperimentFlags: 'keep=1&delhi_modern_web_player=true'
      }
    }
  });
  const rWpcc = renamed.mockWindow.ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS').WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER;
  assert.equal(rWpcc.embedsEnableEmc3ds, true);
  assert.equal(rWpcc.disableOrganicUi, true);
  assert.equal(rWpcc.serializedExperimentFlags, 'keep=1&delhi_modern_web_player=true');
  assert.equal(renamed.getAdopted().length, 0);
  assert.equal(initialEmbedCss.disabled, false);
  assert.equal(initialEmbedCss.isRemoved(), false);
  assert.equal(renamed.MockNode.prototype.appendChild, renamed.origAppendChild);
  const createFn = () => 'embed-v2';
  renamed.mockWindow.yt = { player: { Application: { create: createFn, createAlternate: createFn } } };
  renamed.mockWindow.writeEmbed = () => 'ok';
  renamed.mockWindow.writeEmbed();
  assert.equal(renamed.mockWindow.yt.player.Application.create, createFn);

  // Verify CONTENT_CHECK_REQUIRED is left untouched (no retry, preview preserved)
  const rcCalls = [];
  const rcWindow = {
    fetch: async (input, init) => {
      rcCalls.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      return new Response(
        JSON.stringify({ playabilityStatus: { status: 'CONTENT_CHECK_REQUIRED', reason: 'Content warning' } }),
        { status: 200 }
      );
    }
  };
  const rcCtx = {
    window: rcWindow,
    document: { adoptedStyleSheets: [], addEventListener() {}, querySelectorAll: () => [] },
    location: { href: 'https://www.youtube.com/embed/WARNVID1234', pathname: '/embed/WARNVID1234' },
    CSSStyleSheet: class {
      replaceSync() {}
    },
    URL,
    Headers,
    Request,
    Response,
    Blob,
    TextEncoder,
    TextDecoder,
    DecompressionStream,
    Uint8Array,
    ArrayBuffer,
    Map,
    Set,
    Object,
    Symbol,
    JSON,
    encodeURIComponent
  };
  vm.createContext(rcCtx);
  vm.runInContext(SCRIPTLET_BODY, rcCtx);
  rcWindow.ytcfg = makeYtcfg();
  rcWindow.ytcfg.set({
    VIDEO_ID: 'WARNVID1234',
    PLAYER_VARS: {
      video_id: 'WARNVID1234',
      embedded_player_response: JSON.stringify({
        previewPlayabilityStatus: { status: 'CONTENT_CHECK_REQUIRED', reason: 'Content warning' }
      })
    }
  });
  const warnEpr = JSON.parse(rcWindow.ytcfg.get('PLAYER_VARS').embedded_player_response);
  assert.deepEqual(warnEpr.previewPlayabilityStatus, { status: 'CONTENT_CHECK_REQUIRED', reason: 'Content warning' });
  const rcRes = await rcWindow.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'X-YouTube-Client-Name': '56', 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId: 'WARNVID1234', context: { client: { clientName: 'WEB_EMBEDDED_PLAYER' } } })
  });
  assert.equal((await rcRes.json()).playabilityStatus.status, 'CONTENT_CHECK_REQUIRED');
  assert.equal(rcCalls.length, 1);

  // Verify late injection after player boot leaves ytcfg, UI, links, scripts, and writeEmbed untouched
  for (const tc of [
    { label: 'readyState interactive', readyState: 'interactive' },
    { label: 'movie_player in DOM while loading', readyState: 'loading', moviePlayerPresent: true },
    { label: 'modern controls in DOM while loading', readyState: 'loading', querySelectorMatch: true }
  ]) {
    const lateLink = makeLink({ name: 'embed-ui', href: '/s/other/styles.css' });
    const preExisting = makeYtcfg();
    preExisting.data_ = {
      WEB_PLAYER_CONTEXT_CONFIGS: {
        WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER: {
          embedsEnableEmc3ds: true,
          disableOrganicUi: true,
          jsUrl: '/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js',
          serializedExperimentFlags: 'keep=1&delhi_modern_web_player=true'
        }
      }
    };
    const late = createHarness({
      href: 'https://www.youtube.com/embed/jNQXAC9IVRw',
      pathname: '/embed/jNQXAC9IVRw',
      preExistingYtcfg: preExisting,
      initialLinks: [lateLink],
      readyState: tc.readyState,
      moviePlayerPresent: tc.moviePlayerPresent,
      querySelectorMatch: tc.querySelectorMatch
    });
    const lWpcc = late.mockWindow.ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS').WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER;
    assert.equal(lWpcc.jsUrl, '/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js', tc.label);
    assert.equal(lWpcc.embedsEnableEmc3ds, true, tc.label);
    assert.equal(lWpcc.disableOrganicUi, true, tc.label);
    assert.equal(lWpcc.serializedExperimentFlags, 'keep=1&delhi_modern_web_player=true', tc.label);
    assert.equal(late.getAdopted().length, 0, tc.label);
    assert.equal(lateLink.disabled, false, tc.label);
    assert.equal(lateLink.isRemoved(), false, tc.label);
    assert.equal(late.MockNode.prototype.appendChild, late.origAppendChild, tc.label);
    const fn = () => 'running-modern';
    late.mockWindow.yt = { player: { Application: { create: fn, createAlternate: fn } } };
    late.mockWindow.writeEmbed = () => 'ok';
    late.mockWindow.writeEmbed();
    assert.equal(late.mockWindow.yt.player.Application.create, fn, tc.label);
  }
});
