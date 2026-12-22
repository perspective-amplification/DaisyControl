// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { drawingOfChain, drawingOfRecord, labelLines, layOut, pathText, placeAt } from '../src/model/chain-drawing.js';
import { compileChain } from '../src/model/chain-json.js';
import { noteChain } from '../src/model/chain-notes.js';
import { effectFromTypes } from '../src/model/chain-text.js';
import { applyDrop } from '../src/model/chain-drop.js';
import { withNames } from '../src/model/chain-model.js';

const fx = (key, as) => ({ effect: key, as: as ?? key });
const chainOf = (tree, rest = {}) => withNames({ key: 'x', name: 'X', tree, ...rest });
const draw = (chain, width = 1000, noted = false) => {
  const root = drawingOfChain(chain, (k) => k);
  return layOut(noted ? noteChain(root, chain, { types: new Map(), costs: null }) : root, width);
};
const library = readdirSync('library/chains').map((f) => JSON.parse(readFileSync(`library/chains/${f}`, 'utf8')));
const splitFile = JSON.parse(readFileSync('test/fixtures/chain-format-2.json', 'utf8'));

/** Every problem a drawing could have, whatever the chain. */
function faults(d0) {
  const d = { ...d0, wires: [...d0.wires, ...d0.mono] };
  const out = [];
  const hits = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  d.shapes.forEach((a, i) => {
    if (a.x < 0 || a.y < 0 || a.x + a.w > d.width || a.y + a.h > d.height) out.push(`${a.label} is outside`);
    for (const b of d.shapes.slice(i + 1)) if (hits(a, b)) out.push(`${a.label} overlaps ${b.label}`);
  });
  for (const w of d.wires) {
    w.forEach(([x, y], i) => {
      if (x < 0 || y < 0 || x > d.width || y > d.height) out.push('a wire is outside');
      if (!i) return;
      const [px, py] = w[i - 1];
      if (px !== x && py !== y) out.push(`a wire slants, ${px},${py} to ${x},${y}`);
      const line = { x: Math.min(px, x), y: Math.min(py, y), w: Math.abs(px - x), h: Math.abs(py - y) };
      for (const s of d.shapes) {
        const inside = { x: s.x + 0.5, y: s.y + 0.5, w: s.w - 1, h: s.h - 1 };
        if (line.x < inside.x + inside.w && inside.x < line.x + line.w + 0.001 && line.y < inside.y + inside.h && inside.y < line.y + line.h + 0.001) out.push(`a wire crosses ${s.label}`);
        // The knobs' badges, where knobMarks() puts them; a double wire is 5 wide.
        if (!s.note?.knobs.length) continue;
        const badge = s.type === 'effect' ? { x: s.x, w: s.w } : { x: s.x + s.w / 2 - 12, w: 24 };
        if (line.x - 2.5 < badge.x + badge.w && badge.x < line.x + line.w + 2.5 && line.y - 2.5 < s.y + s.h + 18 && s.y + s.h + 4 < line.y + line.h + 2.5) out.push(`a wire crosses the knobs of ${s.label}`);
      }
    });
  }
  return out;
}

/** Whether the wires, dots and shapes join In to Out. */
function joined(d0) {
  const d = { ...d0, wires: [...d0.wires, ...d0.mono] };
  const on = ([x, y], w) => w.some(([bx, by], i) => i && x >= Math.min(bx, w[i - 1][0]) && x <= Math.max(bx, w[i - 1][0]) && y >= Math.min(by, w[i - 1][1]) && y <= Math.max(by, w[i - 1][1]));
  const edge = ([x, y], s) => x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h;
  const seen = new Set([d.shapes.find((s) => s.label === 'In')]);
  for (const item of seen) {
    for (const w of d.wires) {
      if (seen.has(w)) continue;
      const touches = Array.isArray(item) ? on(w[0], item) || on(w.at(-1), item) || on(item[0], w) || on(item.at(-1), w) : edge(w[0], item) || edge(w.at(-1), item);
      if (touches) seen.add(w);
    }
    if (Array.isArray(item)) for (const s of d.shapes) if (edge(item[0], s) || edge(item.at(-1), s)) seen.add(s);
  }
  return d.shapes.every((s) => seen.has(s));
}

test('a series runs left to right on one line, between the ports', () => {
  const d = draw(chainOf({ series: [fx('a'), fx('b'), fx('c')] }));
  const s = [...d.shapes].sort((p, q) => p.x - q.x);
  assert.deepEqual(s.map((x) => x.label), ['In', 'a', 'b', 'c', 'Out']);
  assert.equal(new Set(s.map((x) => x.y + x.h / 2)).size, 1);
});

test('a long series wraps to the width, in reading order', () => {
  const d = draw(chainOf({ series: [...'abcdef'].map((k) => fx(k)) }), 480);
  assert.ok(d.width <= 480, `${d.width} wide`);
  const effects = d.shapes.filter((s) => s.type === 'effect');
  assert.deepEqual([...effects].sort((a, b) => a.y - b.y || a.x - b.x).map((s) => s.label), [...'abcdef']);
  assert.ok(new Set(effects.map((s) => s.y)).size > 1);
});

test('a block too wide to wrap gives the other rows its width', () => {
  const d = draw(chainOf({ series: [...'abcd'].map((k) => fx(k)).concat({ split: [{ parallel: [fx('e'), fx('f')] }, fx('g')] }) }), 280);
  const rows = new Set(d.shapes.filter((s) => 'abcd'.includes(s.label)).map((s) => s.y));
  assert.ok(d.width > 280 && rows.size === 2, `${d.width} wide, ${rows.size} rows`);
});

test('a parallel block: a lane each, the dry path unless its level is fixed at 0, and a sum', () => {
  const tree = { parallel: [fx('a'), fx('b')] };
  const d = draw(chainOf(tree));
  assert.deepEqual(d.notes.map((n) => n.text), ['dry']);
  assert.equal(d.shapes.filter((s) => s.type === 'sum').length, 1);
  const off = [{ node: 'root', id: 128, value: 0 }];
  assert.deepEqual(draw(chainOf(tree, { fixed: off })).notes, []);
  const control = { id: 0, name: 'Dry', min: 0, max: 1, default: 1, map: [{ to: 'root', id: 128 }] };
  assert.equal(draw(chainOf(tree, { fixed: off, controls: [control] })).notes.length, 1, 'a control can bring it up');
});

test('a split: both sides, an empty one dry, summed only when always mixed to mono', () => {
  const tree = { split: [{ series: [fx('a')] }, { series: [] }] };
  const d = draw(chainOf(tree));
  assert.deepEqual(d.notes.map((n) => n.text), ['dry']);
  assert.equal(d.shapes.filter((s) => s.type === 'sides').length, 2);
  const off = { fixed: [{ node: 'root', id: 145, value: 0 }] };
  const control = { id: 0, name: 'Right', min: 0, max: 1, default: 0, map: [{ to: 'root', id: 145 }] };
  assert.deepEqual(draw(chainOf(tree, off)).notes.map((n) => n.text), ['silent'], 'turned down to nothing');
  assert.equal(pathText(drawingOfChain(chainOf(tree, off), (k) => k)), 'split: left a, right silent');
  assert.deepEqual(draw(chainOf(tree, { controls: [control] })).notes.map((n) => n.text), ['dry'], 'a control can bring it up');
  assert.deepEqual(draw(chainOf(tree, { fixed: [{ node: 'root', id: 144, value: 0 }] })).notes.map((n) => n.text), ['dry'], 'the other side’s level');
  const mono = draw(chainOf(tree, { fixed: [{ node: 'root', id: 129, value: 1 }] }));
  assert.deepEqual(mono.shapes.filter((s) => s.id === 'root').map((s) => s.type).sort(), ['sides', 'sum']);
});

test('nothing overlaps or comes apart: the library’s chains, a split and nested blocks, at any width', () => {
  const nested = chainOf({ series: [fx('a'), { parallel: [{ series: [...'bcdef'].map((k) => fx(k)) }, { parallel: [fx('g'), { series: [fx('h'), fx('i')] }] }, fx('j')] }, { split: [{ series: [fx('k'), fx('l'), { parallel: [fx('m'), fx('n')] }] }, { series: [] }] }, fx('o')] });
  for (const chain of [...library.map(withNames), withNames(splitFile), nested]) {
    for (let width = 200; width <= 1400; width += 40) {
      for (const noted of [false, true]) {
        const d = draw(chain, width, noted);
        assert.deepEqual(faults(d), [], `${chain.name} at ${width}`);
        assert.ok(joined(d), `${chain.name} at ${width}: something is not joined up`);
      }
    }
  }
});

/** The target at the middle of a shape, or at a part of it from 0 to 1. */
const at = (d, label, fx_ = 0.5, fy = 0.5) => {
  const s = d.shapes.find((x) => x.label === label);
  const p = placeAt(d, s.x + s.w * fx_, s.y + s.h * fy);
  return p && [p.where, p.id];
};

test('where a drop goes: a block’s ends, above and below it, and the wires', () => {
  const d = draw(chainOf({ series: [fx('a'), { parallel: [fx('b'), fx('c')] }, fx('e')] }));
  assert.deepEqual(at(d, 'a', 0.05), ['before', 'a']);
  assert.deepEqual(at(d, 'a', 0.95), ['before', 'parallel_1'], 'the wire on to the next');
  assert.deepEqual(at(d, 'a', 0.5, 0.1), ['above', 'a']);
  assert.deepEqual(at(d, 'c', 0.5, 0.9), ['below', 'c']);
  assert.deepEqual(at(d, 'c', 0.95), ['after', 'c']);
  assert.deepEqual(at(d, 'Parallel block'), ['before', 'e'], 'its sum: after the whole block');
  assert.deepEqual(at(d, 'Parallel block', 0.5, 0.01), ['above', 'parallel_1']);
  assert.deepEqual(at(d, 'e', 1.1), ['after', 'e']);
  const dry = d.notes[0];
  assert.deepEqual((({ where, id }) => [where, id])(placeAt(d, dry.x, dry.y)), ['first', 'parallel_1']);
  assert.equal(placeAt(d, 5, d.height - 2), null);
  const s = draw(chainOf({ split: [fx('a'), { series: [] }] }));
  assert.deepEqual((({ where, id }) => [where, id])(placeAt(s, s.notes[0].x, s.notes[0].y)), ['before', 'series_1']);
  assert.deepEqual(at(s, 'Split'), ['before', 'root']);
});

test('every point of a drawing gives a place that can take an effect, marked on it', () => {
  for (const chain of [...library.map(withNames), withNames(splitFile)]) {
    for (const width of [260, 700]) {
      const d = draw(chain, width, true);
      const tried = new Set();
      for (let x = 0; x < d.width; x += 7) {
        for (let y = 0; y < d.height; y += 7) {
          const p = placeAt(d, x, y);
          if (!p || tried.has(p.where + p.id)) continue;
          tried.add(p.where + p.id);
          applyDrop(chain, { add: { effect: 'n' } }, p);
          assert.ok(p.mark.x >= 0 && p.mark.x + p.mark.w <= d.width && p.mark.y > -10 && p.mark.y + p.mark.h < d.height + 10, `${chain.name} ${p.where} ${p.id}`);
        }
      }
      assert.ok(tried.size > d.shapes.length, chain.name);
    }
  }
});

test('the pedal’s record of a chain draws as its JSON does', () => {
  for (const chain of [...library, splitFile]) {
    const { record } = compileChain(chain);
    const a = layOut(drawingOfRecord(record, effectFromTypes(record, chain.name, new Map())), 700);
    const b = draw(withNames(chain), 700);
    const plain = (d) => ({ ...d, shapes: d.shapes.map((s) => ({ ...s, id: null, label: '' })), stretches: d.stretches.length });
    assert.deepEqual(plain(a), plain(b), chain.name);
  }
});

test('a node with no name is refused, not taken for the root', () => {
  assert.throws(() => drawingOfChain({ key: 'x', tree: { series: [{ effect: 'a' }] } }, (k) => k), /no name/);
});

test('wires inside a split are mono, those outside it stereo', () => {
  const d = draw(chainOf({ series: [fx('a'), { split: [{ parallel: [fx('b'), fx('c')] }, { series: [] }] }, fx('e')] }));
  const bars = d.shapes.filter((s) => s.type === 'sides');
  const within = (w) => w.every(([x]) => x >= bars[0].x && x <= bars[1].x + bars[1].w);
  assert.ok(d.mono.length > 6 && d.mono.every(within));
  assert.equal(d.wires.length, 4);
  assert.ok(!d.wires.some(within));
});

test('labels fit two lines, and the path reads in words', () => {
  assert.deepEqual(labelLines('Chorus'), ['Chorus']);
  assert.deepEqual(labelLines('Demo Delay Number 2'), ['Demo Delay', 'Number 2']);
  assert.deepEqual(labelLines('Extraordinarily long names indeed'), ['Extraordina…', 'long names …']);
  const n = drawingOfChain(chainOf({ series: [fx('a'), { split: [{ series: [fx('b'), fx('c')] }, { series: [] }] }] }), (k) => k);
  assert.equal(pathText(n), 'a, then split: left (b, then c), right dry');
});
