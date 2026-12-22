// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { drawingOfChain } from '../src/model/chain-drawing.js';
import { withNames } from '../src/model/chain-model.js';
import { noteChain } from '../src/model/chain-notes.js';
import { CANVAS, INK, chainSvg, drawingFileName } from '../src/model/chain-svg.js';

const chain = withNames({ key: 'x', name: 'X', tree: { series: [{ effect: 'a', as: 'a' }, { split: [{ effect: 'b', as: 'b' }, { series: [] }] }] },
  controls: [{ id: 0, name: 'C', min: 0, max: 1, default: 0, knob: { index: 1 }, map: [{ to: 'a', id: 0 }] }] });
const root = (nameOf = (k) => k) => noteChain(drawingOfChain(chain, nameOf), chain, { types: new Map(), costs: null });

/** Whether every element is closed in order, and no bare & or < is left. */
function wellFormed(text) {
  const open = [];
  const rest = text.replace(/^<\?xml[^>]*\?>/, '').replace(/<(\/?)([a-z]+)((?: [a-zA-Z:-]+="[^"<]*")*)(\/?)>/g, (_, end, tag, _a, self) => {
    if (end) { if (open.pop() !== tag) open.push('wrong'); } else if (!self) open.push(tag);
    return '';
  });
  return !open.length && !/[<>]/.test(rest) && !/&(?!amp;|lt;|gt;|quot;)/.test(text);
}

test('a saved drawing stands on its own', () => {
  const text = chainSvg(root(), { title: 'My chain', stereo: true });
  assert.ok(wellFormed(text));
  assert.match(text, /^<\?xml .*\n<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(text, />My chain<\/text>/);
  assert.match(text, />K2<\/text>/);
  assert.doesNotMatch(text, /class=|var\(|currentColor|url\(|href|NaN|undefined|mask/);
});

test('stereo wires are double, and single throughout on the amp build', () => {
  const count = (stereo) => chainSvg(root(), { title: 'X', stereo }).split(`stroke="${CANVAS}"`).length - 1;
  assert.ok(count(true) > 0);
  assert.equal(count(false), 0);
});

test('names are text, whatever is in them', () => {
  const nasty = '<script>&"\u0000\u0007\uD800\uFFFF';
  const text = chainSvg(root(() => nasty), { title: nasty, stereo: true });
  assert.ok(wellFormed(text));
  assert.ok(text.includes('&lt;script&gt;&amp;'));
  assert.doesNotMatch(text, /[\u0000\u0007\uD800\uFFFF]/u);
});

test('the file’s colours are the style standard’s', () => {
  const css = readFileSync('vendor/pa-style/pa-tokens.css', 'utf8');
  assert.equal(/--pa-ink:\s*(#\w+)/.exec(css)?.[1], INK);
  assert.equal(/\.pa-canvas \{ background: (#\w+)/.exec(css)?.[1], CANVAS);
});

test('file names', () => {
  assert.equal(drawingFileName('Chorus / Drive'), 'Chorus-Drive.svg');
  assert.equal(drawingFileName('../…'), 'chain.svg');
});
