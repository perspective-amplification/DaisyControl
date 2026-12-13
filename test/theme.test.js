// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THEME_KEY, startTheme, themeFrom } from '../src/ui/theme.js';

/** A stand-in menu: a value and its change listener. */
function fakeSelect() {
  /** @type {(() => void) | null} */
  let onChange = null;
  return {
    value: '',
    addEventListener(/** @type {string} */ type, /** @type {() => void} */ fn) { if (type === 'change') onChange = fn; },
    choose(/** @type {string} */ v) { this.value = v; onChange?.(); },
  };
}

function memoryStorage(/** @type {Record<string, string>} */ start = {}) {
  const data = new Map(Object.entries(start));
  return { data, getItem: (/** @type {string} */ k) => data.get(k) ?? null, setItem: (/** @type {string} */ k, /** @type {string} */ v) => { data.set(k, v); } };
}

test('a stored theme is light, dark or the system, and light otherwise', () => {
  assert.equal(themeFrom('dark'), 'dark');
  assert.equal(themeFrom('auto'), 'auto');
  assert.equal(themeFrom('light'), 'light');
  assert.equal(themeFrom(null), 'light');
  assert.equal(themeFrom('purple'), 'light');
});

test('the theme starts light, follows the menu and is kept', () => {
  const select = fakeSelect();
  const root = { dataset: /** @type {Record<string, string>} */ ({}) };
  const storage = memoryStorage();
  startTheme(/** @type {any} */ (select), /** @type {any} */ (root), storage);
  assert.equal(root.dataset.theme, 'light');
  assert.equal(select.value, 'light');
  select.choose('dark');
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(storage.data.get(THEME_KEY), 'dark');
});

test('a kept theme is used next time, and refused storage is no problem', () => {
  const select = fakeSelect();
  const root = { dataset: /** @type {Record<string, string>} */ ({}) };
  startTheme(/** @type {any} */ (select), /** @type {any} */ (root), memoryStorage({ [THEME_KEY]: 'auto' }));
  assert.equal(root.dataset.theme, 'auto');

  const refusing = { getItem() { throw new Error('refused'); }, setItem() { throw new Error('refused'); } };
  const select2 = fakeSelect();
  const root2 = { dataset: /** @type {Record<string, string>} */ ({}) };
  startTheme(/** @type {any} */ (select2), /** @type {any} */ (root2), refusing);
  assert.equal(root2.dataset.theme, 'light');
  select2.choose('dark');
  assert.equal(root2.dataset.theme, 'dark');
});

test('the page applies the same key before its styles load', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const script = html.indexOf(`localStorage.getItem('${THEME_KEY}')`);
  assert.ok(script > 0, 'index.html reads the kept theme');
  assert.ok(script < html.indexOf('vendor/pa-style/pa-tokens.css'), 'before the styles');
});
