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

function createHarness({ href, pathname }) {
  const calls = [];
  let adopted = [];

  class MockCSSStyleSheet {
    replaceSync(text) {
      this.cssText = text;
    }
  }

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
    get adoptedStyleSheets() {
      return adopted;
    },
    set adoptedStyleSheets(value) {
      adopted = value;
    },
    addEventListener() {}
  };

  const mockWindow = { fetch: originalFetch };

  const context = {
    window: mockWindow,
    document: mockDocument,
    location: { href, pathname },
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
    originalFetch,
    calls,
    getAdopted: () => adopted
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

test('ubo/tubeframe.txt includes all 8 active rules and matches real capture URLs', () => {
  const activeLines = FILTER_LIST.split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('!'));

  assert.equal(activeLines.length, 8);
  assert.ok(activeLines.includes('youtube.com,youtube-nocookie.com###player-controls.ytPlayerControlsContainerHost'));
  assert.ok(activeLines.includes('youtube.com,youtube-nocookie.com##+js(tubeframe)'));

  const noopLines = activeLines.filter((l) => l.includes('$script,redirect=noopjs'));
  const exmLines = activeLines.filter((l) => l.includes('/exm=$script'));
  const ssLines = activeLines.filter((l) => l.includes('/ss/$stylesheet'));
  assert.equal(noopLines.length, 2);
  assert.equal(exmLines.length, 2);
  assert.equal(ssLines.length, 2);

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

  const exmRes = exmLines.map(uboPatternToRegExp);
  const exmMatches = [
    'https://www.youtube.com/s/_/ytembeds/_/js/k=ytembeds.base.en_US.8shC5uQdh8w.2021.O/ck=ytembeds.base.qt4fzGrUa_0.L.W.O/am=AAAAAAABAMAB/d=1/exm=base,root/excm=base,root/ed=1/br=1/rs=AGKMywH4LPspX8J2pHZZtFqyFq1PQpGx0g/m=r78Drb',
    'https://www.youtube-nocookie.com/s/_/ytembeds/_/js/k=ytembeds.base.en_US.8shC5uQdh8w.2021.O/ck=ytembeds.base.qt4fzGrUa_0.L.W.O/am=AAAAAAABAMAB/d=1/exm=base,r78Drb,root/excm=base,root/ed=1/br=1/rs=AGKMywH4LPspX8J2pHZZtFqyFq1PQpGx0g/m=Nuilue'
  ];
  for (const url of exmMatches) {
    assert.ok(exmRes.some((re) => re.test(url)), `Expected /exm= block for ${url}`);
  }
  const coreBootstrap =
    'https://www.youtube.com/s/_/ytembeds/_/js/k=ytembeds.base.en_US.8shC5uQdh8w.2021.O/am=AAAAAAABAMAB/d=1/excm=base,root/br=1/rs=AGKMywGzZxc01ohyofVb93qvLrJA8YV40Q/m=root,base';
  assert.equal(exmRes.some((re) => re.test(coreBootstrap)), false, 'Core m=root,base must not be blocked');

  const ssRes = ssLines.map(uboPatternToRegExp);
  assert.ok(
    ssRes.some((re) =>
      re.test(
        'https://www.youtube.com/s/_/ytembeds/_/ss/k=ytembeds.base.qt4fzGrUa_0.L.W.O/am=AAAAAAABAMAB/d=1/br=1/rs=AGKMywHsN4eluPpKC9O8dGDoHGuDTmLqTw/m=root,base'
      )
    )
  );
  assert.equal(
    ssRes.some((re) => re.test('https://www.youtube.com/s/player/e03ac44d/www-player.css')),
    false
  );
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

  assert.equal(getAdopted().length, 1);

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
  assert.equal(sent.contentCheckOk, true);
  assert.equal(sent.racyCheckOk, true);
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

  // Verify CONTENT_CHECK_REQUIRED reactive retry
  let attempt = 0;
  const rcCalls = [];
  const rcWindow = {
    fetch: async (input, init) => {
      attempt++;
      rcCalls.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      return new Response(
        JSON.stringify({ playabilityStatus: { status: attempt === 1 ? 'CONTENT_CHECK_REQUIRED' : 'OK' } }),
        { status: 200 }
      );
    }
  };
  const rcCtx = {
    window: rcWindow,
    document: { adoptedStyleSheets: [], addEventListener() {} },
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
  const rcRes = await rcWindow.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'X-YouTube-Client-Name': '56', 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId: 'WARNVID1234', context: { client: { clientName: 'WEB_EMBEDDED_PLAYER' } } })
  });
  assert.equal((await rcRes.json()).playabilityStatus.status, 'OK');
  assert.equal(rcCalls.length, 2);
  assert.equal(rcCalls[1].headers['x-youtube-client-name'], '1');
});
