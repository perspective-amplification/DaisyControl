// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Copies Perspective Amplification's chain library, the base set, into the
 * app's library/ folder, so Add chain from library works offline and loads
 * nothing from another site (roadmap: chain libraries, step 4).
 *
 * The source is a DaisyChains build: in a DaisyChains checkout beside this
 * repository, run `python tools/make_index.py`, which checks every chain and
 * writes site/. Then, from this repository's root:
 *
 *   node tools/copy-library.js [path to DaisyChains' site/]
 *
 * The index is read with the app's own reader and each chain file is checked
 * against its SHA-256 before anything is written. Record the DaisyChains
 * commit in docs/third-party.md. Node only: the browser never loads it.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIndex } from '../src/model/chain-library.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Reads and checks a library site, returning its index's bytes and each chain
 * file's path and bytes. Throws with the reason if anything is wrong.
 * @param {string} site
 */
export function readSite(site) {
  const indexBytes = readFileSync(join(site, 'index.json'));
  const { library, problems } = readIndex(indexBytes);
  if (!library) throw new Error(`${join(site, 'index.json')}: ${problems.join(' ')}`);
  const files = library.chains.map((c) => {
    const bytes = readFileSync(join(site, c.file));
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (hash !== c.sha256) throw new Error(`${c.file}: its SHA-256 is not the index's`);
    return { file: c.file, bytes };
  });
  return { indexBytes, files };
}

/**
 * Replaces the app's library/ with the site's index and chain files.
 * @param {string} site @param {string} [out]
 */
export function copyLibrary(site, out = join(ROOT, 'library')) {
  const { indexBytes, files } = readSite(site);
  rmSync(join(out, 'chains'), { recursive: true, force: true });
  mkdirSync(join(out, 'chains'), { recursive: true });
  writeFileSync(join(out, 'index.json'), indexBytes);
  for (const f of files) writeFileSync(join(out, f.file), f.bytes);
  return files.map((f) => f.file);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const site = process.argv[2] ?? join(ROOT, '..', 'DaisyChains', 'site');
  try {
    const copied = copyLibrary(site);
    console.log(`Copied index.json and ${copied.length} chain(s) from ${site}: ${copied.join(', ')}`);
    console.log(`library/chains now holds ${readdirSync(join(ROOT, 'library', 'chains')).length} file(s). Record the DaisyChains commit in docs/third-party.md.`);
  } catch (err) {
    console.error(`error: ${/** @type {Error} */ (err).message}`);
    process.exitCode = 1;
  }
}
