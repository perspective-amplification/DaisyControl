// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawingOfChain, layOut } from '../src/model/chain-drawing.js';
import { ALREADY_THERE, applyDrop } from '../src/model/chain-drop.js';
import { firstOrLast, moveTarget, neighbour, stopText } from '../src/model/chain-keys.js';
import { childrenOf, nodeKind, walk, withNames } from '../src/model/chain-model.js';

const fx = (key) => ({ effect: key, as: key });
const S = (...n) => ({ series: n });
const P = (...n) => ({ parallel: n });
const L = (...n) => ({ split: n });
const chainOf = (tree) => withNames({ key: 'x', name: 'X', tree });
const drawn = (chain) => drawingOfChain(chain, (k) => k);
const text = (n, top = true) => {
  const c = childrenOf(n)?.map((k) => text(k, false));
  if (!c) return n.as;
  if (nodeKind(n) === 'series') return c.length ? (top ? c.join(' ') : `{${c.join(' ')}}`) : '-';
  return nodeKind(n) === 'split' ? `[${c.join(' / ')}]` : `(${c.join(' | ')})`;
};
/** The stops from one node, following keys written as l, r, u and d. */
const go = (tree, id, keys) => {
  const root = drawn(chainOf(tree));
  const names = { l: 'left', r: 'right', u: 'up', d: 'down' };
  return [...keys].map((k) => { const to = neighbour(root, id, names[k]); if (to) id = to; return to; }).join(' ');
};
const moved = (tree, id, direction) => {
  const chain = chainOf(tree);
  const target = moveTarget(drawn(chain), id, direction);
  return target && text(applyDrop(chain, { move: id }, target).chain.tree);
};

const MIXED = S(fx('a'), P(S(fx('b'), fx('c')), fx('d')), L(S(fx('e'), fx('f')), fx('g')), fx('h'));

test('left and right follow the signal, up and down go between lanes', () => {
  assert.equal(go(MIXED, 'a', 'rrrrrrrr'), 'b c parallel_1 split_1 e f h ');
  assert.equal(go(MIXED, 'h', 'llllllll'), 'f e split_1 parallel_1 c b a ');
  assert.equal(go(MIXED, 'c', 'dur'), 'd b c');
  assert.equal(go(MIXED, 'f', 'drlll'), 'g h f e split_1');
  assert.equal(go(MIXED, 'a', 'ud'), ' ');
  assert.equal(go(S(fx('a'), L(S(), fx('b')), L(S(), S()), fx('c')), 'a', 'rrrr'), 'split_1 b split_2 c', 'a dry side is no stop');
});

test('every node drawn can be reached, and every stop is drawn', () => {
  for (const tree of [MIXED, P(fx('a'), S(fx('b'), P(fx('c'), fx('d')))), L(S(), S(fx('a'), P(fx('b'), fx('c'))))]) {
    const root = drawn(chainOf(tree));
    const seen = new Set([firstOrLast(root, false)]);
    for (const id of seen) for (const d of ['left', 'right', 'up', 'down']) { const to = neighbour(root, id, d); if (to) seen.add(to); }
    assert.deepEqual([...seen].sort(), [...new Set(layOut(root, 900).shapes.map((s) => s.id).filter(Boolean))].sort());
  }
  assert.equal(firstOrLast(drawn(chainOf(S())), false), null);
  assert.equal(firstOrLast(drawn(chainOf(MIXED)), true), 'h');
});

test('Alt and left or right: along the series, and out of a lane', () => {
  assert.equal(moved(S(fx('a'), fx('b'), fx('c')), 'a', 'right'), 'b a c');
  assert.equal(moved(S(fx('a'), fx('b'), fx('c')), 'c', 'left'), 'a c b');
  assert.equal(moved(S(fx('a'), fx('b')), 'a', 'left'), null);
  assert.equal(moved(S(P(S(fx('a'), fx('b')), fx('c'))), 'b', 'right'), '(a | c) b');
  assert.equal(moved(S(P(S(fx('a'), fx('b')), fx('c'))), 'c', 'left').startsWith('c '), true);
  assert.equal(moved(P(fx('a'), fx('b'), fx('c')), 'b', 'right'), '(a | c) b', 'out of the root');
  assert.equal(moved(S(fx('a'), P(fx('b'), fx('c'))), 'a', 'right'), '(b | c) a', 'past a whole block');
});

test('Alt and up or down: between lanes, and into parallel', () => {
  assert.equal(moved(S(fx('a'), fx('b'), fx('c')), 'b', 'down'), '(a | b) c');
  assert.equal(moved(S(fx('a'), fx('b'), fx('c')), 'b', 'up'), '(b | a) c');
  assert.equal(moved(S(fx('a'), fx('b')), 'a', 'down'), '(b | a)', 'the first goes beside the next');
  assert.equal(moved(S(P(fx('a'), fx('b')), fx('c')), 'c', 'down'), '(a | b | c)');
  assert.equal(moved(S(P(S(fx('a'), fx('b')), fx('c'))), 'b', 'down'), '(a | {c b})');
  assert.equal(moved(S(P(S(fx('a'), fx('b')), fx('c'))), 'b', 'up'), '(b | a | c)');
  assert.equal(moved(S(P(fx('a'), fx('b'))), 'b', 'down'), null);
  assert.equal(moved(S(L(fx('a'), S())), 'a', 'down'), '[- / {a}]');
  assert.equal(moved(S(L(S(), S()), fx('b')), 'b', 'up'), '[{b} / -]');
  assert.equal(moved(S(L(S(), S()), fx('b')), 'b', 'down'), '[- / {b}]');
  assert.equal(moved(S(fx('a')), 'a', 'down'), null);
});

test('any key on any node either moves it, says it is there, or has nowhere to go', () => {
  const chain = chainOf(MIXED);
  const effects = (c) => walk(c).filter((e) => nodeKind(e.node) === 'effect').map((e) => e.name).sort();
  for (const { name } of walk(chain)) {
    for (const d of ['left', 'right', 'up', 'down']) {
      const target = moveTarget(drawn(chain), name, d);
      if (!target) continue;
      try {
        assert.deepEqual(effects(applyDrop(chain, { move: name }, target).chain), effects(chain));
      } catch (e) { assert.ok(e.message === ALREADY_THERE || /split cannot stand/.test(e.message), `${name} ${d}: ${e.message}`); }
    }
  }
});

test('a stop in words', () => {
  const root = drawn(chainOf(MIXED));
  assert.equal(stopText(root, 'a'), 'a');
  assert.equal(stopText(root, 'c'), 'c, branch 1 of 2');
  assert.equal(stopText(root, 'g'), 'g, right side');
  assert.equal(stopText(root, 'split_1'), 'Split, split_1');
});
