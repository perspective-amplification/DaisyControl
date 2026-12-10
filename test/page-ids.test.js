// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

/** Every .js file under a folder. @param {string} dir @returns {string[]} */
function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    return d.isDirectory() ? sources(p) : d.name.endsWith('.js') ? [p] : [];
  });
}

test('every element the page’s code looks up by ID is in index.html, once', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const wanted = new Set();
  for (const file of sources(join(root, 'src'))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\b(?:el|getElementById)\('([a-z0-9-]+)'\)|querySelector(?:All)?\('#([a-z0-9-]+)/g)) {
      wanted.add(m[1] ?? m[2]);
    }
  }
  assert.ok(wanted.size > 50, `found only ${wanted.size} lookups`);
  const missing = [...wanted].filter((id) => !ids.includes(id));
  assert.deepEqual(missing, []);
  const repeated = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(repeated, []);
});
