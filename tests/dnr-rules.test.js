import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT, 'extension');

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

test('extension/manifest.json satisfies MV3 requirements and references existing files', () => {
  const manifest = readJson(path.join(EXT_DIR, 'manifest.json'));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'TubeFrame');
  assert.equal(typeof manifest.version, 'string');
  assert.equal(typeof manifest.description, 'string');
  assert.equal(manifest.minimum_chrome_version, '111');
  assert.deepEqual(manifest.permissions, ['declarativeNetRequest']);
  assert.deepEqual(manifest.host_permissions, [
    'https://www.youtube.com/*',
    'https://www.youtube-nocookie.com/*'
  ]);
  const expectedIcons = {
    16: ['icons/icon16.png', 16],
    48: ['icons/icon48.png', 48],
    128: ['icons/icon128.png', 128]
  };
  assert.deepEqual(manifest.icons, {
    16: 'icons/icon16.png',
    48: 'icons/icon48.png',
    128: 'icons/icon128.png'
  });
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const [relPath, size] of Object.values(expectedIcons)) {
    const buf = fs.readFileSync(path.join(EXT_DIR, relPath));
    assert.ok(buf.subarray(0, 8).equals(PNG_SIG), `Invalid PNG signature: ${relPath}`);
    assert.equal(buf.readUInt32BE(16), size, `Unexpected width for ${relPath}`);
    assert.equal(buf.readUInt32BE(20), size, `Unexpected height for ${relPath}`);
  }
  assert.deepEqual(manifest.action, {
    default_icon: {
      16: 'icons/icon16.png',
      48: 'icons/icon48.png',
      128: 'icons/icon128.png'
    },
    default_title: 'TubeFrame'
  });

  const ruleResources = manifest.declarative_net_request?.rule_resources;
  assert.ok(Array.isArray(ruleResources) && ruleResources.length === 1);
  assert.equal(ruleResources[0].enabled, true);
  assert.ok(fs.statSync(path.join(EXT_DIR, ruleResources[0].path)).isFile());

  assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length === 1);
  const cs = manifest.content_scripts[0];
  assert.equal(cs.world, 'MAIN');
  assert.equal(cs.run_at, 'document_start');
  assert.equal(cs.all_frames, true);
  for (const scriptPath of cs.js) {
    assert.ok(fs.statSync(path.join(EXT_DIR, scriptPath)).isFile(), `Missing script: ${scriptPath}`);
  }
});

test('extension/rules/embed-rules.json has valid unique rules', () => {
  const rules = readJson(path.join(EXT_DIR, 'rules', 'embed-rules.json'));
  assert.equal(rules.length, 4);

  const seenIds = new Set();
  for (const rule of rules) {
    assert.equal(Number.isInteger(rule.id), true);
    assert.equal(seenIds.has(rule.id), false, `Duplicate rule id: ${rule.id}`);
    seenIds.add(rule.id);
    assert.equal(typeof rule.condition?.regexFilter, 'string');
    assert.doesNotThrow(() => new RegExp(rule.condition.regexFilter));
    assert.ok(Array.isArray(rule.condition.resourceTypes) && rule.condition.resourceTypes.length > 0);
  }
});

test('Rule 1 redirects embed player bundles to player_es6.vflset', () => {
  const [rule] = readJson(path.join(EXT_DIR, 'rules', 'embed-rules.json'));
  assert.equal(rule.id, 1);
  assert.equal(rule.action.type, 'redirect');
  assert.deepEqual(rule.condition.resourceTypes, ['script', 'xmlhttprequest', 'other']);

  const re = new RegExp(rule.condition.regexFilter);
  const sub = rule.action.redirect.regexSubstitution.replace(/\\(\d+)/g, '$$$1');

  const cases = [
    [
      'https://www.youtube.com/s/player/e03ac44d/player_embed_es6.vflset/en_US/base.js',
      'https://www.youtube.com/s/player/e03ac44d/player_es6.vflset/en_US/base.js'
    ],
    [
      'https://www.youtube-nocookie.com/s/player/e03ac44d/player_embed_es6_tcl.vflset/en_US/base.js',
      'https://www.youtube-nocookie.com/s/player/e03ac44d/player_es6.vflset/en_US/base.js'
    ],
    [
      'https://www.youtube.com/s/player/e03ac44d/player_embed_es6.vflset/en_US/captions.js',
      'https://www.youtube.com/s/player/e03ac44d/player_es6.vflset/en_US/captions.js'
    ]
  ];

  for (const [input, expected] of cases) {
    assert.ok(re.test(input), `Expected match for ${input}`);
    assert.equal(input.replace(re, sub), expected);
  }
});

test('Rule 2 blocks lazy-loaded ytembeds /exm= chunks but preserves core m=root,base', () => {
  const rules = readJson(path.join(EXT_DIR, 'rules', 'embed-rules.json'));
  const rule = rules.find((r) => r.id === 2);
  assert.ok(rule);
  assert.equal(rule.action.type, 'block');
  assert.deepEqual(rule.condition.resourceTypes, ['script']);

  const re = new RegExp(rule.condition.regexFilter);

  const shouldBlock = [
    'https://www.youtube.com/s/_/ytembeds/_/js/k=ytembeds.base.en_US.8shC5uQdh8w.2021.O/ck=ytembeds.base.qt4fzGrUa_0.L.W.O/am=AAAAAAABAMAB/d=1/exm=base,root/excm=base,root/ed=1/br=1/rs=AGKMywH4LPspX8J2pHZZtFqyFq1PQpGx0g/m=r78Drb',
    'https://www.youtube.com/s/_/ytembeds/_/js/k=ytembeds.base.en_US.8shC5uQdh8w.2021.O/ck=ytembeds.base.qt4fzGrUa_0.L.W.O/am=AAAAAAABAMAB/d=1/exm=base,r78Drb,root/excm=base,root/ed=1/br=1/rs=AGKMywH4LPspX8J2pHZZtFqyFq1PQpGx0g/m=Nuilue',
    'https://www.youtube-nocookie.com/s/_/ytembeds/_/js/k=ytembeds.base.en_US.8shC5uQdh8w.2021.O/ck=ytembeds.base.qt4fzGrUa_0.L.W.O/am=AAAAAAABAMAB/d=1/exm=base,r78Drb,root/excm=base,root/ed=1/br=1/rs=AGKMywH4LPspX8J2pHZZtFqyFq1PQpGx0g/m=n7eo2',
    'https://www.youtube-nocookie.com/s/_/ytembeds/_/js/k=ytembeds.base.en_US.abc/d=1/exm=base,root/m=xYz999'
  ];
  for (const url of shouldBlock) {
    assert.ok(re.test(url), `Expected Rule 2 to block: ${url}`);
  }

  const coreBootstrap =
    'https://www.youtube.com/s/_/ytembeds/_/js/k=ytembeds.base.en_US.8shC5uQdh8w.2021.O/am=AAAAAAABAMAB/d=1/excm=base,root/br=1/rs=AGKMywGzZxc01ohyofVb93qvLrJA8YV40Q/m=root,base';
  assert.equal(re.test(coreBootstrap), false, 'Core m=root,base bootstrapper must not be blocked');
});

test('Rule 3 blocks ytembeds CSS and preserves www-player.css', () => {
  const rules = readJson(path.join(EXT_DIR, 'rules', 'embed-rules.json'));
  const rule = rules.find((r) => r.id === 3);
  assert.ok(rule);
  assert.equal(rule.action.type, 'block');
  assert.deepEqual(rule.condition.resourceTypes, ['stylesheet']);

  const re = new RegExp(rule.condition.regexFilter);
  assert.ok(
    re.test(
      'https://www.youtube.com/s/_/ytembeds/_/ss/k=ytembeds.base.qt4fzGrUa_0.L.W.O/am=AAAAAAABAMAB/d=1/br=1/rs=AGKMywHsN4eluPpKC9O8dGDoHGuDTmLqTw/m=root,base'
    )
  );
  assert.ok(re.test('https://www.youtube-nocookie.com/s/_/ytembeds/_/ss/k=ytembeds.base/m=root,base'));
  assert.equal(re.test('https://www.youtube.com/s/player/e03ac44d/www-player.css'), false);
});

test('Rule 4 sets Referer to youtube-nocookie.com on main_frame /embed/* only', () => {
  const rules = readJson(path.join(EXT_DIR, 'rules', 'embed-rules.json'));
  const rule = rules.find((r) => r.id === 4);
  assert.ok(rule);
  assert.equal(rule.action.type, 'modifyHeaders');
  assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
  assert.deepEqual(rule.action.requestHeaders, [
    {
      header: 'Referer',
      operation: 'set',
      value: 'https://www.youtube-nocookie.com/'
    }
  ]);

  const re = new RegExp(rule.condition.regexFilter);
  assert.ok(re.test('https://www.youtube.com/embed/jNQXAC9IVRw'));
  assert.ok(re.test('https://www.youtube-nocookie.com/embed/HTYEDki1He0'));
  assert.equal(re.test('https://www.youtube.com/watch?v=HTYEDki1He0'), false);
});
