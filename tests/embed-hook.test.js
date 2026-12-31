import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_SOURCE = fs.readFileSync(path.join(ROOT, 'extension', 'src', 'embed-hook.js'), 'utf8');

function createHarness({
  href = 'https://www.youtube.com/embed/HTYEDki1He0',
  pathname = '/embed/HTYEDki1He0',
  throwAdoptedStyleSheetsOnce = false,
  preExistingYtcfg = null,
  resourceEntries = []
} = {}) {
  const calls = [];
  let nextResponseFactory = () =>
    new Response(JSON.stringify({ playabilityStatus: { status: 'OK' } }), { status: 200 });

  let adopted = [];
  let throwCount = throwAdoptedStyleSheetsOnce ? 1 : 0;
  const listeners = new Map();

  class MockCSSStyleSheet {
    replaceSync(text) {
      this.cssText = text;
    }
  }

  const mockDocument = {
    get adoptedStyleSheets() {
      if (throwCount > 0) {
        throwCount--;
        throw new Error('adoptedStyleSheets not ready');
      }
      return adopted;
    },
    set adoptedStyleSheets(value) {
      adopted = value;
    },
    addEventListener(type, cb) {
      listeners.set(type, cb);
    }
  };

  const mockWindow = {
    fetch: async (input, init) => {
      const isReq = input instanceof Request;
      const url = isReq ? input.url : String(input);
      const method = (init?.method || (isReq ? input.method : 'GET')).toUpperCase();
      const headers = new Headers(init?.headers ?? (isReq ? input.headers : undefined));
      let bodyText = null;
      let bodyRaw = null;
      if (init?.body != null) {
        if (typeof init.body === 'string') bodyText = init.body;
        else bodyRaw = init.body;
      } else if (isReq && method !== 'GET') {
        bodyRaw = await input.clone().arrayBuffer();
      }
      calls.push({ url, method, headers: Object.fromEntries(headers.entries()), bodyText, bodyRaw });
      return nextResponseFactory(url, headers, bodyText, bodyRaw);
    }
  };

  if (preExistingYtcfg) {
    mockWindow.ytcfg = preExistingYtcfg;
  }

  const context = {
    window: mockWindow,
    document: mockDocument,
    location: { href, pathname },
    performance:
      resourceEntries === null
        ? undefined
        : {
            getEntriesByType(type) {
              return type === 'resource' ? resourceEntries : [];
            }
          },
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
  vm.runInContext(HOOK_SOURCE, context);

  return {
    mockWindow,
    mockDocument,
    listeners,
    calls,
    getAdopted: () => adopted,
    setNextResponseFactory: (fn) => {
      nextResponseFactory = fn;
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

test('injects EMC3DS hide stylesheet immediately and supports DOMContentLoaded fallback', () => {
  const immediate = createHarness();
  assert.equal(immediate.getAdopted().length, 1);
  assert.match(immediate.getAdopted()[0].cssText, /#player-controls\.ytPlayerControlsContainerHost/);
  assert.equal(immediate.listeners.has('DOMContentLoaded'), false);

  const deferred = createHarness({ throwAdoptedStyleSheetsOnce: true });
  assert.equal(deferred.getAdopted().length, 0);
  assert.equal(deferred.listeners.has('DOMContentLoaded'), true);
  deferred.listeners.get('DOMContentLoaded')();
  assert.equal(deferred.getAdopted().length, 1);
  assert.match(deferred.getAdopted()[0].cssText, /#player-controls\.ytPlayerControlsContainerHost/);
});

test('patches ytcfg.set (1-arg, 2-arg, and pre-existing ytcfg) with minimal flag diff', () => {
  const preExisting = makeYtcfg();
  preExisting.data_ = {
    VIDEO_ID: 'PREEXIST123',
    WEB_PLAYER_CONTEXT_CONFIGS: {
      WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER: {
        embedsEnableEmc3ds: true,
        disableOrganicUi: true,
        jsUrl: '/s/player/e03ac44d/player_embed_es6_tcl.vflset/en_US/base.js',
        serializedExperimentFlags: 'keep=yes'
      }
    },
    PLAYER_VARS: {
      embedded_player_response: JSON.stringify({
        previewPlayabilityStatus: { status: 'ERROR', reason: 'Error 153' }
      })
    }
  };

  const { mockWindow } = createHarness({ preExistingYtcfg: preExisting });
  const preWpcc = mockWindow.ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS').WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER;
  assert.equal(preWpcc.embedsEnableEmc3ds, false);
  assert.equal(preWpcc.disableOrganicUi, false);
  assert.equal(preWpcc.jsUrl, '/s/player/e03ac44d/player_es6.vflset/en_US/base.js');
  assert.equal(
    preWpcc.serializedExperimentFlags,
    'keep=yes&delhi_modern_web_player=false&delhi_modern_web_player_icons=false'
  );
  const preEpr = JSON.parse(mockWindow.ytcfg.get('PLAYER_VARS').embedded_player_response);
  assert.deepEqual(preEpr.previewPlayabilityStatus, { status: 'OK', playableInEmbed: true });
  assert.equal(
    preEpr.embedPreview.thumbnailPreviewRenderer.defaultThumbnail.thumbnails[0].url,
    'https://i.ytimg.com/vi/PREEXIST123/hqdefault.jpg'
  );

  // 1-arg object form
  mockWindow.ytcfg.set({
    VIDEO_ID: 'HTYEDki1He0',
    WEB_PLAYER_CONTEXT_CONFIGS: {
      WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER: {
        embedsEnableEmc3ds: true,
        disableOrganicUi: true,
        jsUrl: '/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js',
        trustedJsUrl: {
          privateDoNotAccessOrElseTrustedResourceUrlWrappedValue:
            '/s/player/e03ac44d/player_embed_es6_tcl.vflset/en_US/base.js'
        },
        serializedExperimentFlags: 'foo=1&delhi_modern_web_player=true&bar=a=b&keep=true'
      }
    },
    PLAYER_VARS: {
      video_id: 'HTYEDki1He0',
      embedded_player_response: JSON.stringify({
        previewPlayabilityStatus: { status: 'UNPLAYABLE', reason: 'Video unavailable' }
      })
    }
  });

  const wpcc1 = mockWindow.ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS').WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER;
  assert.equal(wpcc1.jsUrl, '/s/player/e03ac44d/player_es6.vflset/en_US/base.js');
  assert.equal(
    wpcc1.trustedJsUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue,
    '/s/player/e03ac44d/player_es6.vflset/en_US/base.js'
  );
  assert.equal(
    wpcc1.serializedExperimentFlags,
    'foo=1&delhi_modern_web_player=false&bar=a=b&keep=true&delhi_modern_web_player_icons=false'
  );

  // 2-arg form
  mockWindow.ytcfg.set('WEB_PLAYER_CONTEXT_CONFIGS', {
    WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER: {
      embedsEnableEmc3ds: true,
      disableOrganicUi: true,
      jsUrl: '/s/player/abcd1234/player_embed_es6_tcl.vflset/en_US/base.js',
      serializedExperimentFlags: 'alpha=1'
    }
  });
  const wpcc2 = mockWindow.ytcfg.get('WEB_PLAYER_CONTEXT_CONFIGS').WEB_PLAYER_CONTEXT_CONFIG_ID_EMBEDDED_PLAYER;
  assert.equal(wpcc2.jsUrl, '/s/player/abcd1234/player_es6.vflset/en_US/base.js');
  assert.equal(
    wpcc2.serializedExperimentFlags,
    'alpha=1&delhi_modern_web_player=false&delhi_modern_web_player_icons=false'
  );
});

test('videoseries playlist guard skips restrictedVideoIds and broken thumbnail synthesis', async () => {
  const { mockWindow, calls } = createHarness({
    href: 'https://www.youtube.com/embed/videoseries?list=PL123',
    pathname: '/embed/videoseries'
  });

  mockWindow.ytcfg = makeYtcfg();
  mockWindow.ytcfg.set({
    PLAYER_VARS: {
      video_id: 'videoseries',
      embedded_player_response: JSON.stringify({
        previewPlayabilityStatus: { status: 'UNPLAYABLE', reason: 'Video unavailable' }
      })
    }
  });

  const epr = JSON.parse(mockWindow.ytcfg.get('PLAYER_VARS').embedded_player_response);
  assert.deepEqual(epr.previewPlayabilityStatus, { status: 'OK', playableInEmbed: true });
  assert.equal(epr.embedPreview, undefined, 'Should not synthesize /vi/videoseries/hqdefault.jpg');

  // Verify 'videoseries' was NOT added to restrictedVideoIds (so fetch is not proactively rewritten)
  await mockWindow.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'X-YouTube-Client-Name': '56', 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId: 'videoseries', context: { client: { clientName: 'WEB_EMBEDDED_PLAYER' } } })
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers['x-youtube-client-name'], '56');
});

test('proactively rewrites gzipped /youtubei/v1/player request for pre-flagged restricted video', async () => {
  const { mockWindow, calls } = createHarness();
  mockWindow.ytcfg = makeYtcfg();
  mockWindow.ytcfg.set({
    VIDEO_ID: 'HTYEDki1He0',
    PLAYER_VARS: {
      video_id: 'HTYEDki1He0',
      embedded_player_response: JSON.stringify({
        previewPlayabilityStatus: { status: 'UNPLAYABLE', reason: 'Video unavailable' }
      })
    }
  });

  const payload = {
    videoId: 'HTYEDki1He0',
    cpn: 'TESTCPN123',
    serializedThirdPartyEmbedConfig: '{}',
    serviceIntegrityDimensions: { poToken: 'LIVE_PO_TOKEN==' },
    context: {
      client: {
        clientName: 'WEB_EMBEDDED_PLAYER',
        clientVersion: '2.20261222.00.00',
        originalUrl: 'https://www.youtube.com/embed/HTYEDki1He0',
        visitorData: 'VISITOR123'
      },
      thirdParty: { embedUrl: 'https://example.com/' }
    },
    playbackContext: {
      contentPlaybackContext: {
        referer: 'https://www.youtube.com/embed/HTYEDki1He0',
        signatureTimestamp: 20802,
        ancestorOrigins: ['https://example.com'],
        encryptedHostFlags: 'HOST_FLAGS'
      }
    }
  };

  const gzBytes = new Uint8Array(zlib.gzipSync(JSON.stringify(payload)));
  await mockWindow.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: {
      'Content-Encoding': 'gzip',
      'X-YouTube-Client-Name': '56',
      'X-YouTube-Client-Version': '2.20261222.00.00'
    },
    body: gzBytes
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers['x-youtube-client-name'], '1');
  assert.equal(calls[0].headers['content-encoding'], undefined);
  assert.equal(calls[0].headers['content-type'], 'application/json');

  const sent = JSON.parse(calls[0].bodyText);
  assert.equal(sent.contentCheckOk, true);
  assert.equal(sent.racyCheckOk, true);
  assert.equal(sent.context.client.clientName, 'WEB');
  assert.equal(sent.context.client.originalUrl, 'https://www.youtube.com/watch?v=HTYEDki1He0');
  assert.equal(sent.context.client.visitorData, 'VISITOR123');
  assert.equal(sent.context.thirdParty, undefined);
  assert.equal(sent.serializedThirdPartyEmbedConfig, undefined);
  assert.equal(sent.playbackContext.contentPlaybackContext.referer, 'https://www.youtube.com/watch?v=HTYEDki1He0');
  assert.equal(sent.playbackContext.contentPlaybackContext.encryptedHostFlags, undefined);
  assert.equal(sent.playbackContext.contentPlaybackContext.ancestorOrigins, undefined);
  assert.equal(sent.playbackContext.contentPlaybackContext.signatureTimestamp, 20802);
  assert.equal(sent.serviceIntegrityDimensions.poToken, 'LIVE_PO_TOKEN==');
  assert.equal(sent.cpn, 'TESTCPN123');
});

test('retries once on UNPLAYABLE response via cloned gzipped Request and never loops', async () => {
  const { mockWindow, calls, setNextResponseFactory } = createHarness();
  const payload = {
    videoId: 'OTHERVIDEO1',
    serviceIntegrityDimensions: { poToken: 'LIVE_PO_TOKEN==' },
    context: {
      client: { clientName: 'WEB_EMBEDDED_PLAYER', originalUrl: 'https://www.youtube.com/embed/OTHERVIDEO1' },
      thirdParty: { embedUrl: 'https://example.com/' }
    },
    playbackContext: { contentPlaybackContext: { signatureTimestamp: 20802 } }
  };

  // Gzip magic-byte detection without Content-Encoding header
  const req1 = new Request('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'X-YouTube-Client-Name': '56' },
    body: zlib.gzipSync(JSON.stringify(payload))
  });

  let attempt = 0;
  setNextResponseFactory(() => {
    attempt++;
    return new Response(
      JSON.stringify({ playabilityStatus: { status: attempt === 1 ? 'UNPLAYABLE' : 'OK' } }),
      { status: 200 }
    );
  });

  const res1 = await mockWindow.fetch(req1);
  assert.equal((await res1.json()).playabilityStatus.status, 'OK');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers['x-youtube-client-name'], '56');
  assert.equal(calls[1].headers['x-youtube-client-name'], '1');
  const sentRetry = JSON.parse(calls[1].bodyText);
  assert.equal(sentRetry.contentCheckOk, true);
  assert.equal(sentRetry.racyCheckOk, true);
  assert.equal(sentRetry.serviceIntegrityDimensions.poToken, 'LIVE_PO_TOKEN==');

  // If a retry also returns UNPLAYABLE, it must stop after 1 retry (2 total calls)
  const fresh = createHarness();
  fresh.setNextResponseFactory(
    () => new Response(JSON.stringify({ playabilityStatus: { status: 'UNPLAYABLE' } }), { status: 200 })
  );
  const res2 = await fresh.mockWindow.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'X-YouTube-Client-Name': '56', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, videoId: 'STILLBLOCKED' })
  });
  assert.equal((await res2.json()).playabilityStatus.status, 'UNPLAYABLE');
  assert.equal(fresh.calls.length, 2, 'Must not retry more than once');
});

test('does not intercept /youtubei/v1/player/ad_break or GET requests', async () => {
  const { mockWindow, calls, setNextResponseFactory } = createHarness();
  setNextResponseFactory(
    () => new Response(JSON.stringify({ playabilityStatus: { status: 'UNPLAYABLE' } }), { status: 200 })
  );

  await mockWindow.fetch('https://www.youtube.com/youtubei/v1/player/ad_break', {
    method: 'POST',
    body: JSON.stringify({ videoId: 'ADBREAKVID' })
  });
  assert.equal(calls.length, 1);

  await mockWindow.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'GET'
  });
  assert.equal(calls.length, 2);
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
    }
  };
  const mockDocument = { adoptedStyleSheets: [], addEventListener() {} };
  const context = {
    window: mockWindow,
    document: mockDocument,
    location: { href: 'https://www.youtube.com/embed/HTYEDki1He0', pathname: '/embed/HTYEDki1He0' },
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
  vm.runInContext(HOOK_SOURCE, context);

  mockWindow.ytcfg = makeYtcfg();
  mockWindow.ytcfg.set({
    VIDEO_ID: 'HTYEDki1He0',
    PLAYER_VARS: {
      video_id: 'HTYEDki1He0',
      embedded_player_response: JSON.stringify({
        previewPlayabilityStatus: { status: 'UNPLAYABLE', reason: 'Video unavailable' }
      })
    }
  });

  await mockWindow.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'X-YouTube-Client-Name': '56', 'Content-Type': 'application/json' },
    body: realStringify({
      videoId: 'HTYEDki1He0',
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

test('retries reactively on ERROR and CONTENT_CHECK_REQUIRED and clears CONTENT_CHECK_REQUIRED preview', async () => {
  for (const status of ['ERROR', 'CONTENT_CHECK_REQUIRED']) {
    const h = createHarness();
    let attempt = 0;
    h.setNextResponseFactory(() => {
      attempt++;
      return new Response(
        JSON.stringify({ playabilityStatus: { status: attempt === 1 ? status : 'OK' } }),
        { status: 200 }
      );
    });

    const res = await h.mockWindow.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: { 'X-YouTube-Client-Name': '56', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoId: `VID_${status}`,
        serviceIntegrityDimensions: { poToken: 'LIVE_PO_TOKEN==' },
        context: { client: { clientName: 'WEB_EMBEDDED_PLAYER' } },
        playbackContext: { contentPlaybackContext: { signatureTimestamp: 20802 } }
      })
    });
    assert.equal((await res.json()).playabilityStatus.status, 'OK');
    assert.equal(h.calls.length, 2, `Expected single retry for ${status}`);
    assert.equal(h.calls[1].headers['x-youtube-client-name'], '1');
  }

  const preview = createHarness();
  preview.mockWindow.ytcfg = makeYtcfg();
  preview.mockWindow.ytcfg.set({
    VIDEO_ID: 'CONTENTWARN',
    PLAYER_VARS: {
      video_id: 'CONTENTWARN',
      embedded_player_response: JSON.stringify({
        previewPlayabilityStatus: { status: 'CONTENT_CHECK_REQUIRED', reason: 'Content warning' }
      })
    }
  });
  const epr = JSON.parse(preview.mockWindow.ytcfg.get('PLAYER_VARS').embedded_player_response);
  assert.deepEqual(epr.previewPlayabilityStatus, { status: 'OK', playableInEmbed: true });
});

test('auto-repairs malformed /embed/<id>&... URLs via location.replace and skips hooks', () => {
  const cases = [
    { pathname: '/embed/_TACvHnbng8&t', search: '', hash: '', expected: '/embed/_TACvHnbng8?t' },
    {
      pathname: '/embed/_TACvHnbng8&t=30',
      search: '?autoplay=1',
      hash: '#top',
      expected: '/embed/_TACvHnbng8?t=30&autoplay=1#top'
    }
  ];

  for (const tc of cases) {
    let replaced = null;
    const origFetch = async () => new Response('{}');
    const mockWindow = { fetch: origFetch };
    const mockDocument = { adoptedStyleSheets: [], addEventListener() {} };
    const context = {
      window: mockWindow,
      document: mockDocument,
      location: {
        href: `https://www.youtube.com${tc.pathname}${tc.search}${tc.hash}`,
        pathname: tc.pathname,
        search: tc.search,
        hash: tc.hash,
        replace(url) {
          replaced = url;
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
    vm.createContext(context);
    vm.runInContext(HOOK_SOURCE, context);
    assert.equal(replaced, tc.expected);
    assert.equal(mockWindow.fetch, origFetch);
  }
});

test('rewrites cross-origin resolve_url to same-origin on youtube-nocookie.com', async () => {
  const { mockWindow, calls } = createHarness({
    href: 'https://www.youtube-nocookie.com/embed/HTYEDki1He0',
    pathname: '/embed/HTYEDki1He0'
  });

  // String URL call
  await mockWindow.fetch('https://www.youtube.com/youtubei/v1/navigation/resolve_url?prettyPrint=false', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=HTYEDki1He0' })
  });
  assert.equal(calls[0].url, 'https://www.youtube-nocookie.com/youtubei/v1/navigation/resolve_url?prettyPrint=false');

  // Request instance call
  const req = new Request('https://www.youtube.com/youtubei/v1/navigation/resolve_url?prettyPrint=false', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=HTYEDki1He0' })
  });
  await mockWindow.fetch(req);
  assert.equal(calls[1].url, 'https://www.youtube-nocookie.com/youtubei/v1/navigation/resolve_url?prettyPrint=false');
  assert.ok(calls[1].bodyRaw instanceof ArrayBuffer);

  // Same-origin call passes through unchanged
  await mockWindow.fetch('https://www.youtube-nocookie.com/youtubei/v1/navigation/resolve_url?prettyPrint=false', {
    method: 'POST',
    body: '{}'
  });
  assert.equal(calls[2].url, 'https://www.youtube-nocookie.com/youtubei/v1/navigation/resolve_url?prettyPrint=false');
});

test('writeEmbed clears Application.create once when SW or cache serves unredirected player_embed_es6', () => {
  const cases = [
    {
      label: 'service worker interception',
      entries: [
        {
          name: 'https://www.youtube.com/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js',
          workerStart: 12.5,
          redirectEnd: 0
        }
      ]
    },
    {
      label: 'unredirected cache hit',
      entries: [
        {
          name: 'https://www.youtube.com/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js',
          workerStart: 0,
          redirectEnd: 0
        }
      ]
    },
    {
      label: 'missing performance API fail-safe',
      entries: null
    }
  ];

  for (const tc of cases) {
    const { mockWindow } = createHarness({ resourceEntries: tc.entries });
    const createFn = () => 'embed';
    const altFn = () => 'embed-alt';
    mockWindow.yt = { player: { Application: { create: createFn, createAlternate: altFn } } };

    let calls = 0;
    mockWindow.writeEmbed = () => {
      calls++;
      return 'ok';
    };

    assert.equal(mockWindow.writeEmbed(), 'ok', tc.label);
    assert.equal(calls, 1, tc.label);
    assert.equal('create' in mockWindow.yt.player.Application, false, `${tc.label}: create deleted`);
    assert.equal('createAlternate' in mockWindow.yt.player.Application, false, `${tc.label}: createAlternate deleted`);

    // Second writeEmbed call must preserve classic player_es6 methods once re-registered.
    const classicCreate = () => 'classic';
    const classicAlt = () => 'classic-alt';
    mockWindow.yt.player.Application.create = classicCreate;
    mockWindow.yt.player.Application.createAlternate = classicAlt;
    mockWindow.writeEmbed();
    assert.equal(mockWindow.yt.player.Application.create, classicCreate, `${tc.label}: classic create kept`);
    assert.equal(mockWindow.yt.player.Application.createAlternate, classicAlt, `${tc.label}: classic alt kept`);
  }
});

test('writeEmbed keeps Application.create when DNR redirected or player_es6 already loaded', () => {
  const cases = [
    {
      label: 'clean DNR redirect',
      entries: [
        {
          name: 'https://www.youtube.com/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js',
          workerStart: 0,
          redirectEnd: 42.1
        }
      ]
    },
    {
      label: 'player_es6 already loaded',
      entries: [
        {
          name: 'https://www.youtube.com/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js',
          workerStart: 10.0,
          redirectEnd: 0
        },
        {
          name: 'https://www.youtube.com/s/player/e03ac44d/player_es6.vflset/en_US/base.js',
          workerStart: 0,
          redirectEnd: 0
        }
      ]
    }
  ];

  for (const tc of cases) {
    const { mockWindow } = createHarness({ resourceEntries: tc.entries });
    const createFn = () => 'classic';
    const altFn = () => 'classic-alt';
    mockWindow.yt = { player: { Application: { create: createFn, createAlternate: altFn } } };
    mockWindow.writeEmbed = () => 'ok';

    assert.equal(mockWindow.writeEmbed(), 'ok', tc.label);
    assert.equal(mockWindow.yt.player.Application.create, createFn, `${tc.label}: create preserved`);
    assert.equal(mockWindow.yt.player.Application.createAlternate, altFn, `${tc.label}: createAlternate preserved`);
  }
});
