import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USERSCRIPT_SOURCE = fs.readFileSync(path.join(ROOT, 'userscript', 'tubeframe.user.js'), 'utf8');
const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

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
  vm.runInContext(USERSCRIPT_SOURCE, context);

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

function makeScript(src) {
  return {
    nodeType: 1,
    tagName: 'SCRIPT',
    src,
    getAttribute(attr) {
      return attr === 'src' ? src : null;
    }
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

function triggerBundleSwap(mockWindow) {
  if (!mockWindow.ytcfg) mockWindow.ytcfg = makeYtcfg();
  mockWindow.ytcfg.set({
    WEB_PLAYER_CONTEXT_CONFIGS: {
      WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER: {
        embedsEnableEmc3ds: true,
        disableOrganicUi: true,
        jsUrl: '/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js',
        trustedJsUrl: {
          privateDoNotAccessOrElseTrustedResourceUrlWrappedValue:
            '/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js'
        },
        serializedExperimentFlags: 'keep=1&delhi_modern_web_player=true'
      }
    }
  });
}

test('userscript metadata block is complete and respects clean-room constraints', () => {
  assert.doesNotThrow(() => new vm.Script(USERSCRIPT_SOURCE));
  assert.equal(USERSCRIPT_SOURCE.includes('trustedTypes.createPolicy'), false);
  assert.equal(USERSCRIPT_SOURCE.includes('XMLHttpRequest'), false);

  const metaMatch = USERSCRIPT_SOURCE.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/);
  assert.ok(metaMatch, 'Missing ==UserScript== block');
  const meta = metaMatch[1];

  const expected = [
    '// @name         TubeFrame',
    `// @version      ${PACKAGE_JSON.version}`,
    '// @license      GPL-3.0-or-later',
    '// @downloadURL  https://raw.githubusercontent.com/Dabrogost/TubeFrame/main/userscript/tubeframe.user.js',
    '// @updateURL    https://raw.githubusercontent.com/Dabrogost/TubeFrame/main/userscript/tubeframe.user.js',
    '// @match        https://www.youtube.com/embed/*',
    '// @match        https://www.youtube-nocookie.com/embed/*',
    '// @run-at       document-start',
    '// @grant        none'
  ];
  for (const line of expected) {
    assert.ok(meta.includes(line), `Missing metadata line: ${line}`);
  }
});

test('userscript is a complete no-op on /watch', () => {
  const { mockWindow, MockNode, origAppendChild, origInsertBefore, originalFetch, getAdopted } = createHarness({
    href: 'https://www.youtube.com/watch?v=HTYEDki1He0',
    pathname: '/watch'
  });

  assert.equal(mockWindow.fetch, originalFetch);
  assert.equal(Object.getOwnPropertyDescriptor(mockWindow, 'ytcfg'), undefined);
  assert.equal(Object.getOwnPropertyDescriptor(mockWindow, 'writeEmbed'), undefined);
  assert.equal(MockNode.prototype.appendChild, origAppendChild);
  assert.equal(MockNode.prototype.insertBefore, origInsertBefore);
  assert.equal(getAdopted().length, 0);
});

test('writeEmbed hook deletes Application.create and createAlternate once after jsUrl swaps', () => {
  const { mockWindow } = createHarness({
    href: 'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw',
    pathname: '/embed/jNQXAC9IVRw'
  });

  const observed = [];
  mockWindow.yt = {
    player: {
      Application: {
        create: () => 'embed-create',
        createAlternate: () => 'embed-create-alt'
      }
    }
  };

  mockWindow.writeEmbed = () => {
    observed.push({
      hasCreate: 'create' in mockWindow.yt.player.Application,
      hasCreateAlt: 'createAlternate' in mockWindow.yt.player.Application
    });
  };

  // Before jsUrl swaps, writeEmbed must leave Application untouched.
  mockWindow.writeEmbed();
  assert.deepEqual(observed[0], { hasCreate: true, hasCreateAlt: true });

  triggerBundleSwap(mockWindow);
  mockWindow.writeEmbed();
  assert.deepEqual(observed[1], { hasCreate: false, hasCreateAlt: false });

  // Simulate player_es6 repopulating Application.create; subsequent call must not delete it again.
  mockWindow.yt.player.Application.create = () => 'classic-create';
  mockWindow.yt.player.Application.createAlternate = () => 'classic-create-alt';
  mockWindow.writeEmbed();
  assert.deepEqual(observed[2], { hasCreate: true, hasCreateAlt: true });
});

test('Node.prototype hooks drop lazy /exm= EMC3DS scripts only after jsUrl swaps', () => {
  const { mockWindow, MockNode, origAppendChild, origInsertBefore, appended, inserted } = createHarness({
    href: 'https://www.youtube.com/embed/jNQXAC9IVRw',
    pathname: '/embed/jNQXAC9IVRw'
  });

  assert.equal(MockNode.prototype.appendChild, origAppendChild);
  assert.equal(MockNode.prototype.insertBefore, origInsertBefore);

  triggerBundleSwap(mockWindow);

  const host = new MockNode();
  const emc3dsChunk = makeScript(
    'https://www.youtube.com/s/_/ytembeds/_/js/k=ytembeds.base/d=1/exm=base,root/excm=base,root/m=r78Drb'
  );
  const coreBootstrap = makeScript(
    'https://www.youtube.com/s/_/ytembeds/_/js/k=ytembeds.base/d=1/excm=base,root/m=root,base'
  );
  const classicPlayer = makeScript('https://www.youtube.com/s/player/e03ac44d/player_es6.vflset/en_US/base.js');

  assert.equal(host.appendChild(emc3dsChunk), emc3dsChunk);
  assert.equal(host.insertBefore(emc3dsChunk, null), emc3dsChunk);
  host.appendChild(coreBootstrap);
  host.insertBefore(classicPlayer, null);

  assert.equal(appended.length, 1);
  assert.equal(appended[0], coreBootstrap);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].node, classicPlayer);
});

test('disables and removes EMC3DS stylesheets only after jsUrl swaps while leaving www-player.css intact', () => {
  const initialEmbedCss = makeLink({ name: 'embed-ui', href: '/s/other/styles.css' });
  const initialPlayerCss = makeLink({ name: 'www-player', href: '/s/player/e03ac44d/www-player.css' });

  const { mockWindow, triggerMutations, winListeners, isObserverDisconnected } = createHarness({
    href: 'https://www.youtube.com/embed/jNQXAC9IVRw',
    pathname: '/embed/jNQXAC9IVRw',
    initialLinks: [initialEmbedCss, initialPlayerCss]
  });

  assert.equal(initialEmbedCss.disabled, false);
  assert.equal(initialEmbedCss.isRemoved(), false);

  triggerBundleSwap(mockWindow);

  assert.equal(initialEmbedCss.disabled, true);
  assert.equal(initialEmbedCss.isRemoved(), true);
  assert.equal(initialPlayerCss.disabled, false);
  assert.equal(initialPlayerCss.isRemoved(), false);

  const dynamicEmcCss = makeLink({ href: 'https://www.youtube.com/s/_/ytembeds/_/ss/k=ytembeds.base/m=root,base' });
  const dynamicPlayerCss = makeLink({ href: 'https://www.youtube.com/s/player/e03ac44d/www-player.css' });
  triggerMutations([{ addedNodes: [dynamicEmcCss, dynamicPlayerCss] }]);

  assert.equal(dynamicEmcCss.disabled, true);
  assert.equal(dynamicEmcCss.isRemoved(), true);
  assert.equal(dynamicPlayerCss.disabled, false);
  assert.equal(dynamicPlayerCss.isRemoved(), false);

  assert.equal(isObserverDisconnected(), false);
  winListeners.get('load')();
  assert.equal(isObserverDisconnected(), true);
});

test('renamed bundle leaves userscript UI, flags, scripts, links, and writeEmbed untouched', () => {
  const initialEmbedCss = makeLink({ name: 'embed-ui', href: '/s/other/styles.css' });
  const h = createHarness({
    href: 'https://www.youtube.com/embed/jNQXAC9IVRw',
    pathname: '/embed/jNQXAC9IVRw',
    initialLinks: [initialEmbedCss]
  });

  h.mockWindow.ytcfg = makeYtcfg();
  h.mockWindow.ytcfg.set({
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

  const wpcc = h.mockWindow.ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS').WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER;
  assert.equal(wpcc.embedsEnableEmc3ds, true);
  assert.equal(wpcc.disableOrganicUi, true);
  assert.equal(wpcc.serializedExperimentFlags, 'keep=1&delhi_modern_web_player=true');
  assert.equal(h.getAdopted().length, 0);
  assert.equal(initialEmbedCss.disabled, false);
  assert.equal(initialEmbedCss.isRemoved(), false);
  assert.equal(h.MockNode.prototype.appendChild, h.origAppendChild);
  assert.equal(h.MockNode.prototype.insertBefore, h.origInsertBefore);

  const createFn = () => 'embed-v2';
  h.mockWindow.yt = { player: { Application: { create: createFn, createAlternate: createFn } } };
  h.mockWindow.writeEmbed = () => 'ok';
  assert.equal(h.mockWindow.writeEmbed(), 'ok');
  assert.equal(h.mockWindow.yt.player.Application.create, createFn);
});

test('late injection after player boot leaves userscript UI, flags, links, scripts, and writeEmbed untouched', () => {
  const cases = [
    { label: 'readyState interactive', readyState: 'interactive' },
    { label: 'readyState complete', readyState: 'complete' },
    { label: 'movie_player in DOM while loading', readyState: 'loading', moviePlayerPresent: true },
    { label: 'modern controls in DOM while loading', readyState: 'loading', querySelectorMatch: true }
  ];

  for (const tc of cases) {
    const initialEmbedCss = makeLink({ name: 'embed-ui', href: '/s/other/styles.css' });
    const preExisting = makeYtcfg();
    preExisting.data_ = {
      WEB_PLAYER_CONTEXT_CONFIGS: {
        WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER: {
          embedsEnableEmc3ds: true,
          disableOrganicUi: true,
          jsUrl: '/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js',
          trustedJsUrl: {
            privateDoNotAccessOrElseTrustedResourceUrlWrappedValue:
              '/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js'
          },
          serializedExperimentFlags: 'keep=1&delhi_modern_web_player=true'
        }
      }
    };

    const h = createHarness({
      href: 'https://www.youtube.com/embed/jNQXAC9IVRw',
      pathname: '/embed/jNQXAC9IVRw',
      preExistingYtcfg: preExisting,
      initialLinks: [initialEmbedCss],
      readyState: tc.readyState,
      moviePlayerPresent: tc.moviePlayerPresent,
      querySelectorMatch: tc.querySelectorMatch
    });

    const wpcc = h.mockWindow.ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS').WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER;
    assert.equal(wpcc.jsUrl, '/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js', tc.label);
    assert.equal(wpcc.embedsEnableEmc3ds, true, tc.label);
    assert.equal(wpcc.disableOrganicUi, true, tc.label);
    assert.equal(wpcc.serializedExperimentFlags, 'keep=1&delhi_modern_web_player=true', tc.label);
    assert.equal(h.getAdopted().length, 0, tc.label);
    assert.equal(initialEmbedCss.disabled, false, tc.label);
    assert.equal(initialEmbedCss.isRemoved(), false, tc.label);
    assert.equal(h.MockNode.prototype.appendChild, h.origAppendChild, tc.label);
    assert.equal(h.MockNode.prototype.insertBefore, h.origInsertBefore, tc.label);

    const createFn = () => 'running-modern';
    h.mockWindow.yt = { player: { Application: { create: createFn, createAlternate: createFn } } };
    h.mockWindow.writeEmbed = () => 'ok';
    assert.equal(h.mockWindow.writeEmbed(), 'ok', tc.label);
    assert.equal(h.mockWindow.yt.player.Application.create, createFn, tc.label);
  }

  // Pre-existing ytcfg BEFORE boot must still swap and enable suppression.
  const preBootCfg = makeYtcfg();
  preBootCfg.data_ = {
    WEB_PLAYER_CONTEXT_CONFIGS: {
      WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER: {
        embedsEnableEmc3ds: true,
        disableOrganicUi: true,
        jsUrl: '/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js',
        serializedExperimentFlags: 'keep=1'
      }
    }
  };
  const preBoot = createHarness({
    href: 'https://www.youtube.com/embed/jNQXAC9IVRw',
    pathname: '/embed/jNQXAC9IVRw',
    preExistingYtcfg: preBootCfg,
    readyState: 'loading'
  });
  assert.equal(
    preBoot.mockWindow.ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS').WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER.jsUrl,
    '/s/player/e03ac44d/player_es6.vflset/en_US/base.js'
  );
  assert.equal(preBoot.getAdopted().length, 1);
});

test('patches ytcfg, guards /embed/videoseries, and recovers Error 153 via gzipped WEB/1 fetch', async () => {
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

test('defeats AdGuard JSON.stringify proxy and strips clientScreen=CHANNEL and params=8AUB', async () => {
  const realStringify = JSON.stringify;
  const proxiedJSON = {
    parse: JSON.parse,
    stringify: new Proxy(realStringify, {
      apply(target, thisArg, args) {
        const obj = args[0];
        if (obj && typeof obj === 'object' && obj.context?.client) {
          obj.context.client.clientScreen = 'CHANNEL';
          obj.params = '8AUB';
        }
        return Reflect.apply(target, thisArg, args);
      }
    })
  };

  const calls = [];
  const mockWindow = {
    fetch: async (input, init) => {
      calls.push({ url: String(input), bodyText: init?.body ?? null });
      return new Response(JSON.stringify({ playabilityStatus: { status: 'OK' } }), { status: 200 });
    },
    addEventListener() {}
  };
  const mockDocument = {
    documentElement: {},
    adoptedStyleSheets: [],
    addEventListener() {},
    querySelectorAll: () => []
  };
  class MockNode {}
  MockNode.prototype.appendChild = (n) => n;
  MockNode.prototype.insertBefore = (n) => n;
  class MockMutationObserver {
    observe() {}
    disconnect() {}
  }

  const context = {
    window: mockWindow,
    document: mockDocument,
    location: { href: 'https://www.youtube.com/embed/_TACvHnbng8', pathname: '/embed/_TACvHnbng8' },
    Node: MockNode,
    MutationObserver: MockMutationObserver,
    CSSStyleSheet: class {
      replaceSync(t) {
        this.cssText = t;
      }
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
    JSON: proxiedJSON,
    encodeURIComponent
  };
  vm.createContext(context);
  vm.runInContext(USERSCRIPT_SOURCE, context);

  mockWindow.ytcfg = makeYtcfg();
  mockWindow.ytcfg.set({
    VIDEO_ID: '_TACvHnbng8',
    PLAYER_VARS: {
      video_id: '_TACvHnbng8',
      embedded_player_response: JSON.stringify({
        previewPlayabilityStatus: { status: 'UNPLAYABLE', reason: 'Video unavailable' }
      })
    }
  });

  await mockWindow.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'X-YouTube-Client-Name': '56', 'Content-Type': 'application/json' },
    body: realStringify({
      videoId: '_TACvHnbng8',
      params: '8AUB',
      serviceIntegrityDimensions: { poToken: 'LIVE_PO_TOKEN==' },
      context: { client: { clientName: 'WEB_EMBEDDED_PLAYER', clientScreen: 'CHANNEL' } },
      playbackContext: { params: '8AUB', contentPlaybackContext: { signatureTimestamp: 20802 } }
    })
  });

  assert.equal(calls.length, 1);
  const sent = JSON.parse(calls[0].bodyText);
  assert.equal(sent.context.client.clientScreen, 'WATCH');
  assert.equal(sent.params, undefined);
  assert.equal(sent.playbackContext.params, undefined);
  assert.equal(sent.serviceIntegrityDimensions.poToken, 'LIVE_PO_TOKEN==');
});

test('userscript repairs malformed /embed/<id>&... URLs, rewrites resolve_url, and respects CONTENT_CHECK_REQUIRED', async () => {
  let replaced = null;
  const origFetch = async () => new Response('{}');
  const malformedWindow = { fetch: origFetch, addEventListener() {} };
  const malformedCtx = {
    window: malformedWindow,
    document: { documentElement: {}, adoptedStyleSheets: [], addEventListener() {}, querySelectorAll: () => [] },
    location: {
      href: 'https://www.youtube.com/embed/_TACvHnbng8&t=12',
      pathname: '/embed/_TACvHnbng8&t=12',
      search: '?autoplay=1',
      hash: '#h',
      replace(u) {
        replaced = u;
      }
    },
    Node: class {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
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
  vm.runInContext(USERSCRIPT_SOURCE, malformedCtx);
  assert.equal(replaced, '/embed/_TACvHnbng8?t=12&autoplay=1#h');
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

  let attempt = 0;
  const rCalls = [];
  const rWin = {
    fetch: async (input, init) => {
      attempt++;
      rCalls.push({
        url: String(input),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        bodyText: typeof init?.body === 'string' ? init.body : null
      });
      return new Response(
        JSON.stringify({ playabilityStatus: { status: attempt === 1 ? 'ERROR' : 'OK' } }),
        { status: 200 }
      );
    },
    addEventListener() {}
  };
  const rCtx = {
    window: rWin,
    document: { documentElement: {}, adoptedStyleSheets: [], addEventListener() {}, querySelectorAll: () => [] },
    location: { href: 'https://www.youtube.com/embed/RTEST123456', pathname: '/embed/RTEST123456' },
    Node: class {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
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
  vm.createContext(rCtx);
  vm.runInContext(USERSCRIPT_SOURCE, rCtx);
  const errRes = await rWin.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'X-YouTube-Client-Name': '56', 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId: 'RTEST123456', context: { client: { clientName: 'WEB_EMBEDDED_PLAYER' } } })
  });
  assert.equal((await errRes.json()).playabilityStatus.status, 'OK');
  assert.equal(rCalls.length, 2);
  assert.equal(rCalls[1].headers['x-youtube-client-name'], '1');
  const errRetry = JSON.parse(rCalls[1].bodyText);
  assert.equal(errRetry.contentCheckOk, undefined);
  assert.equal(errRetry.racyCheckOk, undefined);

  const cCalls = [];
  const cWin = {
    fetch: async (input, init) => {
      cCalls.push({ url: String(input) });
      return new Response(
        JSON.stringify({ playabilityStatus: { status: 'CONTENT_CHECK_REQUIRED', reason: 'Content warning' } }),
        { status: 200 }
      );
    },
    addEventListener() {}
  };
  const cCtx = {
    window: cWin,
    document: { documentElement: {}, adoptedStyleSheets: [], addEventListener() {}, querySelectorAll: () => [] },
    location: { href: 'https://www.youtube.com/embed/WARNVID1234', pathname: '/embed/WARNVID1234' },
    Node: class {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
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
  vm.createContext(cCtx);
  vm.runInContext(USERSCRIPT_SOURCE, cCtx);
  cWin.ytcfg = makeYtcfg();
  cWin.ytcfg.set({
    VIDEO_ID: 'WARNVID1234',
    PLAYER_VARS: {
      video_id: 'WARNVID1234',
      embedded_player_response: JSON.stringify({
        previewPlayabilityStatus: { status: 'CONTENT_CHECK_REQUIRED', reason: 'Content warning' }
      })
    }
  });
  const cEpr = JSON.parse(cWin.ytcfg.get('PLAYER_VARS').embedded_player_response);
  assert.deepEqual(cEpr.previewPlayabilityStatus, { status: 'CONTENT_CHECK_REQUIRED', reason: 'Content warning' });
  const cRes = await cWin.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'X-YouTube-Client-Name': '56', 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId: 'WARNVID1234', context: { client: { clientName: 'WEB_EMBEDDED_PLAYER' } } })
  });
  assert.equal((await cRes.json()).playabilityStatus.status, 'CONTENT_CHECK_REQUIRED');
  assert.equal(cCalls.length, 1);
});
