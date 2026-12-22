// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import {
  BlockSetting, branchOf, childrenOf, insertNode, isEmptyBlock, isSplitSide, limits, moveNode, nodeAt, nodeKind, removeNode, setBlockKind,
  setBlockSetting, walk, withNames, wrapNode,
} from './chain-model.js';

/** @typedef {Record<string, any>} ChainJson */
/** @typedef {Record<string, any>} NodeJson */
/** @typedef {import('./chain-model.js').NodePath} NodePath */

/**
 * What a drop on the chain's drawing does, as one edit. The user places
 * effects beside each other; the series and parallel blocks that takes are
 * made here, and those it leaves with nothing to do are taken away. Pure
 * functions, no DOM code.
 */

/**
 * @typedef {object} DropTarget
 * @property {'before' | 'after' | 'above' | 'below' | 'first'} where Before or after a node in series
 *   with it, above or below it in parallel with it, or as the first branch of a parallel block
 * @property {string} id The node's name, "root" for the root
 */

/** What is dropped: a node of the chain, by name, or a new one. @typedef {{ move: string } | { add: NodeJson }} Dropped */

/** Said when a drop would change nothing. */
export const ALREADY_THERE = 'it is already there';

/** @param {ChainJson} chain @param {string} name */
function entryOf(chain, name) {
  const found = walk(chain).find((e) => e.name === name);
  if (!found) throw new RangeError(`the chain has no node called ${name}`);
  return found;
}

/** The chain's shape without its blocks' names, to see whether an edit changed it. @param {NodeJson} node @returns {any} */
function shape(node) {
  const children = childrenOf(node);
  return children ? [nodeKind(node), ...children.map(shape)] : node.as ?? node.effect;
}

/**
 * Makes room at a target: the chain, with a new block in it if the target
 * needs one, and the block and place for a node to go into.
 * @param {ChainJson} chain With every node named @param {DropTarget} target
 * @returns {{ chain: ChainJson, parent: NodePath, index: number }}
 */
function makeRoom(chain, { where, id }) {
  const { node, path } = entryOf(chain, id);
  if (isEmptyBlock(node)) return { chain, parent: path, index: 0 };
  const kind = nodeKind(node);
  const parent = path.slice(0, -1);
  const i = path[path.length - 1];
  const holder = path.length ? nodeKind(nodeAt(chain, parent)) : null;
  if (where === 'first') return { chain, parent: path, index: 0 };
  const series = where === 'before' || where === 'after';
  const second = where === 'after' || where === 'below' ? 1 : 0;
  const wanted = series ? 'series' : 'parallel';
  if (holder === wanted) return { chain, parent, index: i + second };
  if (kind === wanted) return { chain, parent: path, index: second ? /** @type {any[]} */ (childrenOf(node)).length : 0 };
  let out = wrapNode(chain, path, wanted);
  // The two effects alone, as the drawing has them: with the pedal's default
  // dry level of 1 the dry signal would be mixed in as well.
  if (!series) out = setBlockSetting(out, path, BlockSetting.DRY_LEVEL, 0);
  return { chain: out, parent: path, index: second };
}

/**
 * Whether a parallel block passes its one branch on unchanged: no dry signal,
 * and no setting of its own or mapping to one.
 * @param {ChainJson} chain @param {string} name
 */
function isPlain(chain, name) {
  const own = (chain.fixed ?? []).filter((/** @type {any} */ f) => f.node === name);
  return own.some((/** @type {any} */ f) => f.id === BlockSetting.DRY_LEVEL && f.value === 0)
    && !own.some((/** @type {any} */ f) => branchOf(f.id) >= 0)
    && !(chain.controls ?? []).some((/** @type {any} */ c) => (c.map ?? []).some((/** @type {any} */ m) => m.to === name));
}

/**
 * Takes a block away if it no longer does anything: one with nothing in it,
 * a series of one, or a plain parallel block of one. The sound is the same.
 * @param {ChainJson} chain @param {string} name
 * @returns {{ chain: ChainJson, dropped: string[] }} The same chain if it stays
 */
function tidyBlock(chain, name) {
  const { node, path } = entryOf(chain, name);
  const children = childrenOf(node);
  const kind = nodeKind(node);
  const stays = { chain, dropped: [] };
  if (!children || kind === 'split') return stays;
  if (!children.length) return !path.length || isSplitSide(chain, path) ? stays : removeNode(chain, path);
  if (children.length > 1 || (kind === 'parallel' && !isPlain(chain, name))) return stays;
  if (!path.length) return kind === 'parallel' ? { chain: setBlockKind(chain, path, 'series').chain, dropped: [] } : stays;
  // In its place, so its branch or side keeps its settings.
  const out = structuredClone(chain);
  const siblings = /** @type {NodeJson[]} */ (childrenOf(nodeAt(out, path.slice(0, -1))));
  const only = children[0];
  const joins = nodeKind(only) === 'series' && nodeKind(nodeAt(out, path.slice(0, -1))) === 'series';
  siblings.splice(path[path.length - 1], 1, ...structuredClone(joins ? only.series : [only]));
  if (out.fixed) out.fixed = out.fixed.filter((/** @type {any} */ f) => f.node !== name);
  if (out.fixed && !out.fixed.length) delete out.fixed;
  return { chain: out, dropped: [] };
}

/** Refuses a drop that would take the chain past what a chain can hold. @param {ChainJson} before @param {ChainJson} after */
function checkSize(before, after) {
  const size = (/** @type {ChainJson} */ c) => { const all = walk(c); return { nodes: all.length, depth: Math.max(...all.map((e) => e.depth)) }; };
  const was = size(before);
  const now = size(after);
  if (now.nodes > limits.nodes && now.nodes > was.nodes) throw new RangeError(`a chain holds at most ${limits.nodes} effects and blocks`);
  if (now.depth > limits.depth && now.depth > was.depth) throw new RangeError(`blocks can stand at most ${limits.depth} deep inside each other`);
}

/** The names of the blocks a node is in, innermost first. @param {ChainJson} chain @param {NodePath} path */
const blocksAround = (chain, path) => path.map((_, n) => walk(chain).find((e) => e.path.join() === path.slice(0, n).join())?.name ?? 'root').reverse();

/** Tidies the block a node left, and those around it as far as that changes them. @param {ChainJson} chain @param {string[]} blocks */
function tidyAfter(chain, blocks) {
  let out = chain;
  const dropped = [];
  for (const name of blocks) {
    if (!walk(out).some((e) => e.name === name)) continue;
    const r = tidyBlock(out, name);
    if (r.chain === out) break;
    out = r.chain;
    dropped.push(...r.dropped);
  }
  return { chain: out, dropped };
}

/**
 * The chain after a drop. Throws a RangeError saying why if the pedal could
 * not run the result (a split inside a split), or if nothing would change.
 * @param {ChainJson} chain @param {Dropped} what @param {DropTarget} target
 * @returns {{ chain: ChainJson, dropped: string[], name: string }} The name of the node dropped
 */
export function applyDrop(chain, what, target) {
  const named = withNames(chain);
  if ('add' in what) {
    const room = makeRoom(named, target);
    const out = insertNode(room.chain, room.parent, room.index, what.add);
    checkSize(named, out);
    return { chain: out, dropped: [], name: /** @type {any[]} */ (childrenOf(nodeAt(out, room.parent)))[room.index].as };
  }
  const { path } = entryOf(named, what.move);
  if (what.move === target.id) throw new RangeError(ALREADY_THERE);
  const to = entryOf(named, target.id).path;
  if (path.every((v, i) => to[i] === v)) throw new RangeError('a block cannot be moved into itself');
  const around = blocksAround(named, path);
  const room = makeRoom(named, target);
  const moved = moveNode(room.chain, entryOf(room.chain, what.move).path, room.parent, room.index);
  const tidied = tidyAfter(moved.chain, around);
  if (JSON.stringify(shape(tidied.chain.tree)) === JSON.stringify(shape(named.tree))) throw new RangeError(ALREADY_THERE);
  checkSize(named, tidied.chain);
  return { chain: tidied.chain, dropped: [...moved.dropped, ...tidied.dropped], name: what.move };
}

/**
 * Takes a node out of the chain, and any block that leaves with nothing to do.
 * @param {ChainJson} chain @param {string} name
 * @returns {{ chain: ChainJson, dropped: string[] }}
 */
export function dropOut(chain, name) {
  const named = withNames(chain);
  const { path } = entryOf(named, name);
  const r = removeNode(named, path);
  const tidied = tidyAfter(r.chain, blocksAround(named, path));
  return { chain: tidied.chain, dropped: [...r.dropped, ...tidied.dropped] };
}
