import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageExtension } from '../scripts/package-release.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function readCentralDirectoryNames(zipBuf) {
  let eocdOffset = -1;
  for (let i = zipBuf.byteLength - 22; i >= Math.max(0, zipBuf.byteLength - 65557); i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset !== -1, 'EOCD record not found in ZIP');

  const entryCount = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  const names = [];
  let cursor = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    assert.equal(zipBuf.readUInt32LE(cursor), 0x02014b50, 'Invalid Central Directory header signature');
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    names.push(zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8'));
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

test('packageExtension produces deterministic release ZIP and matching SHA256SUMS.txt', async () => {
  const tempBase = await mkdtemp(join(tmpdir(), 'tubeframe-release-'));
  try {
    const releaseA = join(tempBase, 'rel-a');
    const releaseB = join(tempBase, 'rel-b');

    const resA = await packageExtension({ rootDir: ROOT, releaseDir: releaseA });
    const resB = await packageExtension({ rootDir: ROOT, releaseDir: releaseB });

    assert.equal(resA.zipFilename, `tubeframe-v${resA.version}.zip`);
    assert.equal(resA.sha256, resB.sha256, 'ZIP output must be deterministic across runs');

    const zipBytes = await readFile(resA.zipPath);
    const actualSha = createHash('sha256').update(zipBytes).digest('hex');
    assert.equal(actualSha, resA.sha256);

    const sumsText = await readFile(resA.checksumPath, 'utf8');
    assert.equal(sumsText, `${resA.sha256}  ${resA.zipFilename}\n`);

    const names = readCentralDirectoryNames(zipBytes);
    assert.deepEqual(names, [
      'icons/icon128.png',
      'icons/icon16.png',
      'icons/icon48.png',
      'manifest.json',
      'rules/embed-rules.json',
      'src/embed-hook.js'
    ]);
  } finally {
    await rm(tempBase, { recursive: true, force: true });
  }
});

test('packageExtension excludes _metadata, dotfiles, and OS junk from extension/', async () => {
  const tempBase = await mkdtemp(join(tmpdir(), 'tubeframe-filter-'));
  try {
    const extCopy = join(tempBase, 'extension');
    const releaseDir = join(tempBase, 'release');
    await cp(join(ROOT, 'extension'), extCopy, { recursive: true });
    await mkdir(join(extCopy, '_metadata'), { recursive: true });
    await writeFile(join(extCopy, '_metadata', 'junk.txt'), 'junk');
    await writeFile(join(extCopy, '.DS_Store'), 'junk');
    await writeFile(join(extCopy, 'Thumbs.db'), 'junk');

    const result = await packageExtension({ rootDir: ROOT, extensionDir: extCopy, releaseDir });
    const names = readCentralDirectoryNames(await readFile(result.zipPath));

    assert.deepEqual(names, [
      'icons/icon128.png',
      'icons/icon16.png',
      'icons/icon48.png',
      'manifest.json',
      'rules/embed-rules.json',
      'src/embed-hook.js'
    ]);
  } finally {
    await rm(tempBase, { recursive: true, force: true });
  }
});
