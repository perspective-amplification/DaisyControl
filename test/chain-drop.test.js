// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALREADY_THERE, applyDrop, dropOut } from '../src/model/chain-drop.js';
import { compileChain } from '../src/model/chain-json.js';
import { childrenOf, insertNode, moveNode, nodeKind, removeNode, splitNode, walk, withFileFormat, withNames } from '../src/model/chain-model.js';

const fx = (key) => ({ effect: key, as: key });
const S = (...n) => ({ series: n });
const P = (...n) => ({ parallel: n });
const L = (...n) => ({ split: n });
const chainOf = (tree, rest = {}) => withNames({ key: 'x', name: 'X', tree, ...rest });
/** A tree as text: "a (b | c)", with [left / right] for a split and "-" for a dry side. */
const text = (n, top = true) => {
  const c = childrenOf(n)?.map((k) => text(k, false));
  if (!c) return n.as;
  if (nodeKind(n) === 'series') return c.length ? (top ? c.join(' ') : `{${c.join(' ')}}`) : '-';
  return nodeKind(n) === 'split' ? `[${c.join(' / ')}]` : `(${c.join(' | ')})`;
};
const add = (tree, where, id, rest) => applyDrop(chainOf(tree, rest), { add: { effect: 'n' } }, { where, id });
const move = (tree, name, where, id, rest) => applyDrop(chainOf(tree, rest), { move: name }, { where, id });
const dry0 = (node) => [{ node, id: 128, value: 0 }];

test('a new effect: in series, in parallel, as a branch and on a dry side', () => {
  const ab = S(fx('a'), fx('b'));
  assert.equal(text(add(ab, 'before', 'a').chain.tree), 'n a b');
  assert.equal(text(add(ab, 'after', 'a').chain.tree), 'a n b');
  const beside = add(ab, 'above', 'b').chain;
  assert.equal(text(beside.tree), 'a (n | b)');
  assert.deepEqual(beside.fixed, dry0('parallel_1'), 'only what is drawn is heard');
  const par = S(P(fx('a'), fx('b')));
  assert.equal(text(add(par, 'below', 'a').chain.tree), '(a | n | b)', 'another branch, not a block inside a block');
  assert.equal(add(par, 'below', 'a').chain.fixed, undefined, 'a block that was there keeps its dry level');
  assert.equal(text(add(par, 'after', 'a').chain.tree), '({a n} | b)');
  assert.equal(text(add(par, 'after', 'parallel_1').chain.tree), '(a | b) n');
  assert.equal(text(add(par, 'below', 'parallel_1').chain.tree), '(a | b | n)');
  assert.equal(text(add(par, 'first', 'parallel_1').chain.tree), '(n | a | b)');
  assert.equal(text(add(S(L(fx('a'), S())), 'before', 'series_1').chain.tree), '[a / {n}]');
  assert.equal(text(add(S(L(fx('a'), S())), 'after', 'a').chain.tree), '[{a n} / -]');
  assert.equal(text(add(S(L(fx('a'), S())), 'below', 'split_1').chain.tree), '([a / -] | n)');
});

test('a root that is a parallel block or a split can have things before and beside it', () => {
  assert.equal(text(add(P(fx('a'), fx('b')), 'before', 'root', { fixed: dry0('root') }).chain.tree), 'n (a | b)');
  assert.equal(add(P(fx('a'), fx('b')), 'before', 'root', { fixed: dry0('root') }).chain.fixed[0].node, 'parallel_1');
  assert.equal(text(add(P(fx('a'), fx('b')), 'above', 'root').chain.tree), '(n | a | b)');
  assert.equal(text(add(L(fx('a'), S()), 'after', 'root').chain.tree), '[a / -] n');
  assert.equal(text(add(S(), 'after', 'root').chain.tree), 'n');
});

test('moving: the blocks it needs are made and those it empties go', () => {
  const t = S(fx('a'), fx('b'), fx('c'));
  assert.equal(text(move(t, 'a', 'after', 'c').chain.tree), 'b c a');
  assert.equal(text(move(t, 'c', 'below', 'a').chain.tree), '(a | c) b');
  const par = S(P(fx('a'), fx('b')), fx('c'));
  const out = move(par, 'b', 'after', 'c', { fixed: dry0('parallel_1') }).chain;
  assert.equal(text(out.tree), 'a c b');
  assert.equal(out.fixed, undefined);
  assert.equal(text(move(par, 'b', 'after', 'c').chain.tree), '(a) c b', 'a dry signal is still mixed in, so the block stays');
  const gain = [...dry0('parallel_1'), { node: 'parallel_1', id: 144, value: 0.5 }];
  assert.equal(text(move(par, 'b', 'after', 'c', { fixed: gain }).chain.tree), '(a) c b', 'its gain is heard, so the block stays');
  const lane = S(P(S(fx('a'), fx('b')), fx('c')));
  assert.equal(text(move(lane, 'c', 'before', 'a', { fixed: dry0('parallel_1') }).chain.tree), 'c a b', 'the lane joins the series around it');
  assert.equal(text(move(S(L(fx('a'), fx('b'))), 'a', 'after', 'b').chain.tree), '[- / {b a}]');
  assert.equal(text(move(par, 'parallel_1', 'after', 'c').chain.tree), 'c (a | b)', 'a whole block moves');
});

test('drops that cannot be, or change nothing, say so', () => {
  const t = S(fx('a'), fx('b'), P(fx('c'), fx('d')));
  const there = new RegExp(ALREADY_THERE);
  assert.throws(() => move(t, 'a', 'before', 'b'), there);
  assert.throws(() => move(t, 'a', 'after', 'a'), there);
  assert.throws(() => move(t, 'c', 'above', 'd'), there);
  assert.throws(() => move(t, 'parallel_1', 'after', 'c'), /into itself/);
  assert.throws(() => applyDrop(chainOf(S(L(fx('a'), S()))), { add: splitNode() }, { where: 'after', id: 'a' }), /inside another split/);
  assert.throws(() => move(S(L(fx('a'), S()), fx('b')), 'split_1', 'before', 'gone'), /no node called/);
});

test('a chain is not taken past the pedal’s limits', () => {
  const full = S(...Array.from({ length: 31 }, (_, i) => fx(`e${i}`)));
  assert.throws(() => add(full, 'after', 'e3'), /at most 32/);
  assert.equal(walk(move(S(...full.series.slice(0, 30)), 'e1', 'above', 'e3').chain).length, 32);
  assert.throws(() => add(S(P(S(P(S(P(fx('a'), fx('b')), fx('c')), fx('d')), fx('e')), fx('f')), fx('g')), 'after', 'a'), /at most 6 deep/);
});

test('taking out leaves no block with nothing to do', () => {
  const c = chainOf(S(P(fx('a'), fx('b')), fx('c')), { fixed: dry0('parallel_1') });
  assert.equal(text(dropOut(c, 'a').chain.tree), 'b c');
  assert.equal(text(dropOut(chainOf(S(L(fx('a'), fx('b')))), 'a').chain.tree), '[- / b]');
  assert.equal(text(dropOut(chainOf(S(P(fx('a')), fx('c'))), 'a').chain.tree), 'c');
});

test('a control on a branch’s gain follows the branch', () => {
  const c = chainOf(S(P(fx('a'), fx('b'))), { controls: [{ id: 0, name: 'B level', map: [{ to: 'parallel_1', id: 145 }] }] });
  const at = (chain) => chain.controls[0].map?.map((m) => m.id);
  assert.deepEqual(at(insertNode(c, [0], 0, { effect: 'n' })), [146]);
  assert.deepEqual(at(removeNode(c, [0, 0]).chain), [144]);
  assert.deepEqual(at(moveNode(c, [0, 1], [0], 0).chain), [144], 'moved within the block');
  const gone = removeNode(c, [0, 1]);
  assert.equal(at(gone.chain), undefined);
  assert.match(gone.dropped.join(), /B level/);
  assert.match(moveNode(c, [0, 1], [], 1).dropped.join(), /B level/);
});

test('every drop on every place gives a chain that compiles, with each effect once', () => {
  const trees = [S(fx('a'), P(S(fx('b'), fx('c')), fx('d')), L(S(fx('e'), P(fx('f'), fx('g'))), S()), fx('h')), P(fx('a'), S(fx('b'), P(fx('c'), fx('d')))), L(fx('a'), S(fx('b'), fx('c')))];
  let done = 0;
  for (const tree of trees) {
    const chain = chainOf(tree);
    const names = walk(chain).map((e) => e.name);
    const effects = (c) => walk(c).filter((e) => nodeKind(e.node) === 'effect').map((e) => e.name).sort();
    for (const what of [{ add: { effect: 'n', as: 'n' } }, { add: splitNode() }, ...names.slice(1).map((move) => ({ move }))]) {
      for (const id of names) {
        for (const where of ['before', 'after', 'above', 'below']) {
          let r;
          try { r = applyDrop(chain, what, { where, id }); } catch (e) { assert.ok(e instanceof RangeError, String(e)); continue; }
          done++;
          const at = `${JSON.stringify(what)} ${where} ${id}: ${text(r.chain.tree)}`;
          assert.deepEqual(effects(r.chain), [...effects(chain), ...(what.add?.effect ? ['n'] : [])].sort(), at);
          assert.deepEqual(compileChain(withFileFormat(r.chain)).problems ?? [], [], at);
        }
      }
    }
  }
  assert.ok(done > 200, `${done} drops`);
});
