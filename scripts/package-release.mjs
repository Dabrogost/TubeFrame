// Copyright (C) 2026 Dabrogost
// SPDX-License-Identifier: GPL-3.0-or-later

import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT_DIR = resolve(__dirname, '..');

// Deterministic DOS timestamp: 2026-01-01 00:00:00
const FIXED_DOS_TIME = 0;
const FIXED_DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const UTF8_FLAG = 0x0800;

const IGNORED_NAMES = new Set(['_metadata', '.DS_Store', 'Thumbs.db', 'desktop.ini']);

function shouldIgnoreEntry(name) {
  return name.startsWith('.') || IGNORED_NAMES.has(name);
}

async function collectFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (shouldIgnoreEntry(entry.name)) continue;
    const fullPath = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(fullPath)));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (err) {
    throw new Error(`Unable to read ${label} (${filePath}): ${err.message}`);
  }
}

export function buildDeterministicZip(entries) {
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of sorted) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const deflated = deflateRawSync(rawBuf, { level: 9 });
    const useDeflate = deflated.byteLength < rawBuf.byteLength;
    const compBuf = useDeflate ? deflated : rawBuf;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(rawBuf) >>> 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(FIXED_DOS_TIME, 10);
    localHeader.writeUInt16LE(FIXED_DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compBuf.byteLength, 18);
    localHeader.writeUInt32LE(rawBuf.byteLength, 22);
    localHeader.writeUInt16LE(nameBuf.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(FIXED_DOS_TIME, 12);
    centralHeader.writeUInt16LE(FIXED_DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compBuf.byteLength, 20);
    centralHeader.writeUInt32LE(rawBuf.byteLength, 24);
    centralHeader.writeUInt16LE(nameBuf.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, compBuf);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.byteLength + nameBuf.byteLength + compBuf.byteLength;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralBuf.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

export async function packageExtension({
  rootDir = DEFAULT_ROOT_DIR,
  extensionDir = resolve(rootDir, 'extension'),
  releaseDir = resolve(rootDir, 'release')
} = {}) {
  const pkg = await readJson(resolve(rootDir, 'package.json'), 'package.json');
  const manifest = await readJson(resolve(extensionDir, 'manifest.json'), 'extension/manifest.json');

  const pkgVersion = String(pkg?.version || '').trim();
  const manifestVersion = String(manifest?.version || '').trim();
  if (!pkgVersion || !manifestVersion) {
    throw new Error(
      `Missing version field (package.json: "${pkgVersion}", extension/manifest.json: "${manifestVersion}").`
    );
  }
  if (pkgVersion !== manifestVersion) {
    throw new Error(
      `Version mismatch: package.json is "${pkgVersion}" but extension/manifest.json is "${manifestVersion}".`
    );
  }

  const allFiles = await collectFiles(extensionDir);
  if (allFiles.length === 0) {
    throw new Error(`Extension directory is empty: ${extensionDir}`);
  }

  const entries = [];
  for (const absPath of allFiles) {
    const relPath = relative(extensionDir, absPath).split('\\').join('/');
    const data = await readFile(absPath);
    entries.push({ name: relPath, data });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));

  const zipped = buildDeterministicZip(entries);
  const sha256 = createHash('sha256').update(zipped).digest('hex');

  const zipFilename = `tubeframe-v${pkgVersion}.zip`;
  const zipPath = resolve(releaseDir, zipFilename);
  const checksumPath = resolve(releaseDir, 'SHA256SUMS.txt');

  await rm(releaseDir, { recursive: true, force: true });
  await mkdir(releaseDir, { recursive: true });
  await writeFile(zipPath, zipped);
  await writeFile(checksumPath, `${sha256}  ${zipFilename}\n`, 'utf8');

  return {
    version: pkgVersion,
    fileCount: entries.length,
    files: entries.map((e) => e.name),
    zipFilename,
    zipPath,
    checksumPath,
    bytes: zipped.byteLength,
    sha256
  };
}

async function main() {
  const result = await packageExtension();
  console.log(`Packaged ${result.fileCount} files -> release/${result.zipFilename} (${result.bytes} bytes)`);
  console.log('Checksum written -> release/SHA256SUMS.txt');
  console.log(`SHA-256: ${result.sha256}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('Package failed:', err.message);
    process.exit(1);
  });
}
