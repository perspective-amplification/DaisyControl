// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { knobLabel } from './panel.js';
import { ChainJsonLimits, SPLIT_FILE_FORMAT, compileChain, uniqueName } from './chain-json.js';
import { valueFits } from './type-catalogue.js';

/**
 * A chain held for editing in its JSON form (DaisyFX
 * docs/design/chain-json.md): a nested tree whose nodes have names, so names
 * stay put while nodes are added and moved, and node numbers are worked out
 * only when the chain is written as a record.
 *
 * Every edit is a pure function that returns a new chain and leaves the one
 * it was given alone, so the editor can keep earlier chains for undo. Edits
 * that take something away also say what went with it, in plain words.
 *
 * A node is found by its path: the indices of the blocks' children from the
 * root, [] for the root itself.
 *
 * No DOM code.
 */

/** @typedef {import('./chain-json.js').Problem} Problem */
/** @typedef {import('./type-catalogue.js').EffectType} EffectType */
/** @typedef {import('../link/records.js').Sound} Sound */
/** @typedef {Record<string, any>} ChainJson */
/** @typedef {Record<string, any>} NodeJson */
/** @typedef {number[]} NodePath */

/** @typedef {'series' | 'parallel' | 'split'} BlockKind */

/**
 * Blocks' settings: IDs on their nodes (protocol, "Chain record"). A
 * parallel block has all but the mix to mono; a split block has that and a
 * level for each side, on the branch gains' IDs.
 */
export const BlockSetting = Object.freeze({ DRY_LEVEL: 128, MIX_TO_MONO: 129, BRANCH_GAIN: 144, WET_ONLY: 176 });
/** A split block's sides, in the order it holds them. */
export const SIDE_NAMES = Object.freeze(['Left', 'Right']);
/** Branches the settings' IDs leave room for (144 + branch up to 175). */
const MAX_BRANCH_SETTINGS = 32;

/** @param {NodeJson} node @returns {'effect' | BlockKind} */
export function nodeKind(node) {
  if ('effect' in node) return 'effect';
  if ('split' in node) return 'split';
  return 'series' in node ? 'series' : 'parallel';
}

/** @param {NodeJson} node @returns {NodeJson[] | null} */
export function childrenOf(node) {
  if ('series' in node) return node.series;
  if ('parallel' in node) return node.parallel;
  if ('split' in node) return node.split;
  return null;
}

/** Whether a node is an empty block, as a split's dry side is. @param {NodeJson} node */
export const isEmptyBlock = (node) => childrenOf(node)?.length === 0;

/** Whether a node or anything in it is a split. @param {NodeJson} node @returns {boolean} */
const holdsSplit = (node) => nodeKind(node) === 'split' || (childrenOf(node) ?? []).some(holdsSplit);

/**
 * Whether the place at a path is inside a split, and so runs in mono; the
 * split itself is not.
 * @param {ChainJson} chain @param {NodePath} path
 */
export function isInsideSplit(chain, path) {
  return path.some((_, n) => nodeKind(nodeAt(chain, path.slice(0, n))) === 'split');
}

/** Whether a path is a direct side of a split. @param {ChainJson} chain @param {NodePath} path */
export function isSplitSide(chain, path) {
  return path.length > 0 && nodeKind(nodeAt(chain, path.slice(0, -1))) === 'split';
}

/**
 * The chain with the file format its blocks need: one with a split says
 * format 2, and one without goes back to format 1.
 * @param {ChainJson} chain @returns {ChainJson}
 */
export function withFileFormat(chain) {
  if (holdsSplit(chain.tree)) return chain.format === SPLIT_FILE_FORMAT ? chain : { ...chain, format: SPLIT_FILE_FORMAT };
  return (chain.format ?? 1) === 1 ? chain : { ...chain, format: 1 };
}

const TWO_SIDES = 'a split has exactly two sides: put it inside one of them';
const NO_NESTED_SPLIT = 'a split cannot stand inside another split';

/**
 * The block at a path, for a node to go into. A split's side that is one
 * effect on its own is first put in a series block, so it can take another.
 * @param {ChainJson} chain @param {NodePath} path @param {NodeJson} node What goes in
 */
function blockToFill(chain, path, node) {
  let block = nodeAt(chain, path);
  if (nodeKind(block) === 'split') throw new RangeError(TWO_SIDES);
  if (nodeKind(block) === 'effect') {
    if (!isSplitSide(chain, path)) throw new RangeError('an effect holds no other nodes');
    const used = usedNames(chain).add('root');
    block = { series: [block], as: uniqueName('series', true, used) };
    /** @type {NodeJson[]} */ (childrenOf(nodeAt(chain, path.slice(0, -1))))[path[path.length - 1]] = block;
  }
  if (holdsSplit(node) && isInsideSplit(chain, path)) throw new RangeError(NO_NESTED_SPLIT);
  return block;
}

/** An empty series block with a new name, as a split's dry side. @param {ChainJson} chain @returns {NodeJson} */
const emptySide = (chain) => ({ series: [], as: uniqueName('series', true, usedNames(chain).add('root')) });
/** @param {NodeJson} node @param {boolean} root */
const nameOfNode = (node, root) => (root ? 'root' : node.as);

/**
 * @typedef {object} NodeEntry
 * @property {NodeJson} node
 * @property {NodePath} path
 * @property {number} number Node number in the record (pre-order)
 * @property {string | undefined} name
 * @property {number} depth Levels below the root
 */

/**
 * Every node in pre-order, as the record numbers them.
 * @param {ChainJson} chain
 * @returns {NodeEntry[]}
 */
export function walk(chain) {
  /** @type {NodeEntry[]} */
  const out = [];
  /** @param {NodeJson} node @param {NodePath} path */
  const visit = (node, path) => {
    out.push({ node, path, number: out.length, name: nameOfNode(node, path.length === 0), depth: path.length });
    (childrenOf(node) ?? []).forEach((c, i) => visit(c, [...path, i]));
  };
  visit(chain.tree, []);
  return out;
}

/**
 * @param {ChainJson} chain @param {NodePath} path
 * @returns {NodeJson}
 */
export function nodeAt(chain, path) {
  let node = chain.tree;
  for (const i of path) {
    const children = childrenOf(node);
    if (!children || i < 0 || i >= children.length) throw new RangeError(`no node at ${path.join('.')}`);
    node = children[i];
  }
  return node;
}

/** @param {ChainJson} chain @returns {ChainJson} */
const clone = (chain) => structuredClone(chain);

/** @param {ChainJson} chain */
function usedNames(chain) {
  return new Set(walk(chain).map((e) => e.name).filter((n) => typeof n === 'string'));
}

/**
 * The chain with every node but the root named, keeping names it has. New
 * names follow the type key, or series_1, parallel_1 and split_1 for blocks.
 * @param {ChainJson} chain
 * @returns {ChainJson}
 */
export function withNames(chain) {
  const out = clone(chain);
  const used = usedNames(out);
  used.add('root');
  for (const e of walk(out)) {
    if (e.depth === 0 || typeof e.node.as === 'string') continue;
    const kind = nodeKind(e.node);
    e.node.as = uniqueName(kind === 'effect' ? e.node.effect : kind, kind !== 'effect', used);
  }
  return out;
}

/**
 * Names every unnamed node in a subtree about to join the chain, and renames
 * any whose name the chain already uses.
 * @param {NodeJson} sub @param {Set<string>} used
 */
function nameSubtree(sub, used) {
  /** @param {NodeJson} n */
  const visit = (n) => {
    const kind = nodeKind(n);
    if (typeof n.as !== 'string' || used.has(n.as)) {
      n.as = uniqueName(kind === 'effect' ? n.effect : kind, kind !== 'effect', used);
    } else used.add(n.as);
    (childrenOf(n) ?? []).forEach(visit);
  };
  visit(sub);
}

/** A new effect node. @param {string} key @returns {NodeJson} */
export const effectNode = (key) => ({ effect: key });
/** A new block holding the given nodes. @param {BlockKind} kind @param {NodeJson[]} children */
export const blockNode = (kind, children) => ({ [kind]: children });
/** A new split with two empty sides, which pass their channels through dry. */
export const splitNode = () => blockNode('split', [{ series: [] }, { series: [] }]);

/**
 * Puts a node (and anything in it) into a block. The new nodes are named.
 * A split takes nodes only inside its sides, never as a third.
 * @param {ChainJson} chain @param {NodePath} parentPath @param {number} index @param {NodeJson} node
 * @returns {ChainJson}
 */
export function insertNode(chain, parentPath, index, node) {
  const out = clone(chain);
  const parent = blockToFill(out, parentPath, node);
  const children = /** @type {NodeJson[]} */ (childrenOf(parent));
  if (index < 0 || index > children.length) throw new RangeError(`no place ${index} in that block`);
  const sub = structuredClone(node);
  nameSubtree(sub, usedNames(out));
  children.splice(index, 0, sub);
  shiftBranchSettings(out, parent, parentPath, index, +1);
  return out;
}

/**
 * @typedef {object} EditResult
 * @property {ChainJson} chain
 * @property {string[]} dropped What went with the edit, in plain words
 */

/**
 * Takes a node (and anything in it) out of the chain, with the fixed values,
 * starting values, mappings and LED choices that name it. A parallel
 * block's settings for later branches move down with them. A split always has
 * two sides, so a side taken away leaves an empty, dry one, at the same level.
 * @param {ChainJson} chain @param {NodePath} path
 * @returns {EditResult}
 */
export function removeNode(chain, path) {
  if (!path.length) throw new RangeError('the root block cannot be removed');
  const out = clone(chain);
  const parentPath = path.slice(0, -1);
  const parent = nodeAt(out, parentPath);
  const children = /** @type {NodeJson[]} */ (childrenOf(parent));
  const index = path[path.length - 1];
  const sideOfSplit = nodeKind(parent) === 'split';
  if (sideOfSplit && isEmptyBlock(children[index])) throw new RangeError('a side of a split stays, though it may be empty');
  const [gone] = children.splice(index, 1, ...(sideOfSplit ? [emptySide(out)] : []));
  const goneNames = new Set(walk({ tree: gone }).map((e) => e.node.as).filter(Boolean));
  const dropped = dropReferences(out, goneNames);
  if (sideOfSplit) return { chain: out, dropped };
  dropped.push(...dropBranchSettings(out, parent, parentPath, index));
  shiftBranchSettings(out, parent, parentPath, index + 1, -1);
  // A block may not be empty, so a block left with nothing goes too (but
  // never the root, which shows as a problem instead, nor a series block that
  // is a split's side, which is then dry).
  if (!children.length && parentPath.length && !(nodeKind(parent) === 'series' && isSplitSide(out, parentPath))) {
    const up = removeNode(out, parentPath);
    return { chain: up.chain, dropped: [...dropped, `the ${nodeKind(parent)} block ${parent.as}, left empty`, ...up.dropped] };
  }
  return { chain: out, dropped };
}

/**
 * Puts a node in a new block of its own, in its place. Wrapping the root
 * makes a new root, and the old root takes a name of its own.
 * @param {ChainJson} chain @param {NodePath} path @param {'series' | 'parallel'} kind
 * @returns {ChainJson}
 */
export function wrapNode(chain, path, kind) {
  if (path.length && isEmptyBlock(nodeAt(chain, path))) throw new RangeError('an empty side holds nothing to wrap');
  const out = withNames(chain);
  const used = usedNames(out);
  used.add('root');
  if (!path.length) {
    const oldRoot = out.tree;
    oldRoot.as = uniqueName(nodeKind(oldRoot), true, used);
    renameReferences(out, 'root', oldRoot.as);
    out.tree = { [kind]: [oldRoot] };
    return out;
  }
  const parent = nodeAt(out, path.slice(0, -1));
  const children = /** @type {NodeJson[]} */ (childrenOf(parent));
  const index = path[path.length - 1];
  children[index] = { [kind]: [children[index]], as: uniqueName(kind, true, used) };
  return out;
}

/**
 * Takes a block away and puts its nodes in its place. The block's own
 * settings go with it, as do a parallel parent's settings for its branch.
 * The root can be unwrapped only when it holds a single block, which becomes
 * the root. A split's empty sides hold nothing to put in its place.
 * @param {ChainJson} chain @param {NodePath} path
 * @returns {EditResult}
 */
export function unwrapNode(chain, path) {
  const out = withNames(chain);
  const block = nodeAt(out, path);
  const isSplit = nodeKind(block) === 'split';
  const inner = isSplit && path.length ? block.split.filter((/** @type {NodeJson} */ n) => !isEmptyBlock(n)) : childrenOf(block);
  if (!inner) throw new RangeError('an effect is not a block');
  const side = isSplitSide(out, path);
  if (side && inner.length !== 1) throw new RangeError('a side of a split must stay one node');
  if (!inner.length) throw new RangeError('the block is empty: delete it instead');
  const name = blockName(block, path);
  /** @type {string[]} */
  const dropped = [];
  const keep = [];
  for (const f of out.fixed ?? []) {
    if (f.node === name && f.id >= BlockSetting.DRY_LEVEL) dropped.push(`${describeFixed(f)}, the block's own setting`);
    else keep.push(f);
  }
  setList(out, 'fixed', keep);
  if (!path.length) {
    const only = inner.length === 1 ? inner[0] : null;
    if (!only || nodeKind(only) === 'effect') throw new RangeError('the root can be unwrapped only when it holds a single block');
    const was = only.as;
    delete only.as;
    if (typeof was === 'string') renameReferences(out, was, 'root');
    out.tree = only;
    return { chain: out, dropped };
  }
  const parentPath = path.slice(0, -1);
  const parent = nodeAt(out, parentPath);
  const children = /** @type {NodeJson[]} */ (childrenOf(parent));
  const index = path[path.length - 1];
  if (!side) dropped.push(...dropBranchSettings(out, parent, parentPath, index));
  children.splice(index, 1, ...inner);
  shiftBranchSettings(out, parent, parentPath, index + 1, inner.length - 1);
  return { chain: out, dropped };
}

// ---------------------------------------------------------------- block settings

/**
 * Blocks' settings, with their ranges and defaults (the protocol document,
 * "Chain record"). A split's side levels are as a branch's gain.
 */
export const BlockSettingRange = Object.freeze({
  dryLevel: { min: 0, max: 1, default: 1 },
  branchGain: { min: 0, max: 2, default: 1 },
  wetOnly: { min: 0, max: 1, default: 0 },
  mixToMono: { min: 0, max: 1, default: 0 },
});

/**
 * A parallel block's settings as the chain sets them, defaults filled in.
 * @param {ChainJson} chain @param {NodePath} path
 * @returns {{ dryLevel: number, branches: { gain: number, wetOnly: boolean }[] } | null} Null for any other node
 */
export function blockSettings(chain, path) {
  const block = nodeAt(chain, path);
  if (nodeKind(block) !== 'parallel') return null;
  const get = settingReader(chain, block, path);
  return {
    dryLevel: get(BlockSetting.DRY_LEVEL, BlockSettingRange.dryLevel.default),
    branches: block.parallel.map((/** @type {NodeJson} */ _, i) => ({
      gain: get(BlockSetting.BRANCH_GAIN + i, BlockSettingRange.branchGain.default),
      wetOnly: get(BlockSetting.WET_ONLY + i, BlockSettingRange.wetOnly.default) === 1,
    })),
  };
}

/**
 * A split block's settings as the chain sets them, defaults filled in.
 * @param {ChainJson} chain @param {NodePath} path
 * @returns {{ levels: number[], mixToMono: boolean } | null} Null for any other node
 */
export function splitSettings(chain, path) {
  const block = nodeAt(chain, path);
  if (nodeKind(block) !== 'split') return null;
  const get = settingReader(chain, block, path);
  return {
    levels: SIDE_NAMES.map((_, i) => get(BlockSetting.BRANCH_GAIN + i, BlockSettingRange.branchGain.default)),
    mixToMono: get(BlockSetting.MIX_TO_MONO, BlockSettingRange.mixToMono.default) === 1,
  };
}

/** @param {ChainJson} chain @param {NodeJson} block @param {NodePath} path */
function settingReader(chain, block, path) {
  const name = blockName(block, path);
  /** @param {number} id @param {number} dflt @returns {number} */
  return (id, dflt) => (chain.fixed ?? []).find((/** @type {any} */ f) => f.node === name && f.id === id)?.value ?? dflt;
}

/**
 * The range of a block's setting, or null if a block of that kind and size
 * has no such setting.
 * @param {string} kind @param {number} id @param {number} children
 */
export function settingRange(kind, id, children) {
  const branch = branchOf(id);
  const isBranch = branch >= 0 && branch < children;
  if (kind === 'parallel') {
    if (id === BlockSetting.DRY_LEVEL) return BlockSettingRange.dryLevel;
    if (isBranch) return id >= BlockSetting.WET_ONLY ? BlockSettingRange.wetOnly : BlockSettingRange.branchGain;
  } else if (kind === 'split') {
    if (id === BlockSetting.MIX_TO_MONO) return BlockSettingRange.mixToMono;
    if (isBranch && id < BlockSetting.WET_ONLY) return BlockSettingRange.branchGain;
  }
  return null;
}

/**
 * Sets one of a parallel or split block's settings, as a fixed value; set back to its
 * default, the fixed value is removed.
 * @param {ChainJson} chain @param {NodePath} path @param {number} id @param {number} value
 * @returns {ChainJson}
 */
export function setBlockSetting(chain, path, id, value) {
  const named = path.length ? withNames(chain) : chain;
  const block = nodeAt(named, path);
  const kind = nodeKind(block);
  if (kind !== 'parallel' && kind !== 'split') throw new RangeError('only a parallel or split block has settings');
  const range = settingRange(kind, id, /** @type {NodeJson[]} */ (childrenOf(block)).length);
  if (!range) throw new RangeError(`a ${kind} block has no setting ${id}`);
  if (!(value >= range.min && value <= range.max)) throw new RangeError(`${value} is outside ${range.min} to ${range.max}`);
  const name = blockName(block, path);
  return value === range.default ? removeValue(named, 'fixed', name, id) : setValue(named, 'fixed', name, id, value);
}

/**
 * Moves a node (and anything in it) to another place, keeping what names it.
 * A parallel block's settings for the moved branch go with it when it moves
 * within that block, and are dropped when it leaves. A split's two sides
 * swap, their levels too; what leaves a split's side leaves it empty.
 * @param {ChainJson} chain @param {NodePath} from @param {NodePath} toParent @param {number} index
 *   The place in the destination block, counted before the node is taken out
 * @returns {EditResult}
 */
export function moveNode(chain, from, toParent, index) {
  if (!from.length) throw new RangeError('the root block cannot be moved');
  if (toParent.length >= from.length && from.every((v, i) => toParent[i] === v)) {
    throw new RangeError('a block cannot be moved into itself');
  }
  const fromParent = from.slice(0, -1);
  const fromIndex = from[from.length - 1];
  const sameParent = fromParent.length === toParent.length && fromParent.every((v, i) => toParent[i] === v);
  const out = clone(chain);
  const parent = nodeAt(out, fromParent);
  const children = /** @type {NodeJson[]} */ (childrenOf(parent));
  const fromSplit = nodeKind(parent) === 'split';
  if (fromSplit && sameParent) {
    if ((index > fromIndex ? index - 1 : index) !== fromIndex) {
      children.reverse();
      swapSideLevels(out, blockName(parent, fromParent));
    }
    return { chain: out, dropped: [] };
  }
  if (fromSplit && isEmptyBlock(children[fromIndex])) throw new RangeError('an empty side holds nothing to move');
  const [node] = children.splice(fromIndex, 1, ...(fromSplit ? [emptySide(out)] : []));
  const carried = fromSplit ? { fixed: [], maps: [] } : takeBranchSettings(out, parent, fromParent, fromIndex);
  shiftBranchSettings(out, parent, fromParent, fromIndex + 1, -1);

  // The destination's path may pass through the old place's later siblings.
  const dest = [...toParent];
  if (!fromSplit && dest.length > fromParent.length && fromParent.every((v, i) => dest[i] === v) && dest[fromParent.length] > fromIndex) {
    dest[fromParent.length] -= 1;
  }
  const target = blockToFill(out, dest, node);
  const targetChildren = /** @type {NodeJson[]} */ (childrenOf(target));
  const at = sameParent && index > fromIndex ? index - 1 : index;
  if (at < 0 || at > targetChildren.length) throw new RangeError(`no place ${index} in that block`);
  targetChildren.splice(at, 0, node);
  shiftBranchSettings(out, target, dest, at, +1);
  /** @type {string[]} */
  let dropped = [];
  if (sameParent) {
    for (const f of carried.fixed) out.fixed.push({ ...f, id: f.id - fromIndex + at });
    for (const { control, index: place, map } of carried.maps) (control.map ??= []).splice(place, 0, { ...map, id: map.id - fromIndex + at });
  } else {
    dropped = [...carried.fixed.map((f) => `${describeFixed(f)}, which belonged to the branch that moved out of its block`), ...carried.maps.map(describeMap)];
  }
  if (out.fixed && !out.fixed.length) delete out.fixed;
  return { chain: out, dropped };
}

/**
 * Renames a node, and everything that names it.
 * @param {ChainJson} chain @param {NodePath} path @param {string} name
 * @returns {ChainJson}
 */
export function renameNode(chain, path, name) {
  if (!path.length) throw new RangeError('the root block is always called “root”');
  if (!name) throw new RangeError('a node name cannot be empty');
  const before = nodeAt(chain, path).as;
  if (name === before) return chain;
  if (name === 'root' || usedNames(chain).has(name)) throw new RangeError(`the name “${name}” is already used`);
  const out = clone(chain);
  nodeAt(out, path).as = name;
  if (typeof before === 'string') renameReferences(out, before, name);
  return out;
}

/**
 * Why a block cannot become a split, or null if it can: a split has two
 * sides, and no split stands inside another.
 * @param {ChainJson} chain @param {NodePath} path
 * @returns {string | null}
 */
export function whyNotSplit(chain, path) {
  const children = childrenOf(nodeAt(chain, path));
  if (!children) return 'an effect is not a block';
  if (children.length !== 2) return `a split has exactly two sides, and this block holds ${children.length} node${children.length === 1 ? '' : 's'}`;
  return children.some(holdsSplit) || isInsideSplit(chain, path) ? NO_NESTED_SPLIT : null;
}

/**
 * Turns a block into one of another kind. The settings the new kind does not
 * have are dropped; a branch's gain and a split side's level are the same
 * setting, so they stay between those two. A block with two nodes can become
 * a split, and an empty side goes when a split becomes something else.
 * @param {ChainJson} chain @param {NodePath} path @param {BlockKind} kind
 * @returns {EditResult}
 */
export function setBlockKind(chain, path, kind) {
  const was = nodeKind(nodeAt(chain, path));
  if (was === 'effect') throw new RangeError('an effect is not a block');
  if (was === kind) return { chain, dropped: [] };
  /** @type {string[]} */
  const dropped = [];
  const out = clone(chain);
  const node = nodeAt(out, path);
  if (kind === 'split') {
    const why = whyNotSplit(chain, path);
    if (why) throw new RangeError(why);
  }
  /** @type {NodeJson[]} */
  let children = node[was];
  if (was === 'split') {
    if (children.every(isEmptyBlock)) throw new RangeError('both sides are empty: delete the split instead');
    for (const i of [1, 0]) {
      if (!isEmptyBlock(children[i])) continue;
      const gone = children[i].as;
      dropped.push(`the empty ${SIDE_NAMES[i].toLowerCase()} side`);
      if (typeof gone === 'string') dropped.push(...dropReferences(out, new Set([gone])));
      dropped.push(...dropBranchSettings(out, node, path, i));
      children = children.filter((_, k) => k !== i);
      delete node[was];
      node.parallel = children; // so the level left moves to its new branch
      shiftBranchSettings(out, node, path, i + 1, -1);
      delete node.parallel;
    }
  }
  delete node[was];
  node[kind] = children;
  const name = path.length ? node.as : 'root';
  /** @param {{ id: number }} e */
  const lost = (e) => e.id >= BlockSetting.DRY_LEVEL && !settingRange(kind, e.id, children.length);
  const keep = [];
  for (const f of out.fixed ?? []) {
    if (f.node === name && lost(f)) dropped.push(`${describeFixed(f)}, a ${was} block's setting`);
    else keep.push(f);
  }
  setList(out, 'fixed', keep);
  for (const c of out.controls ?? []) {
    if (!c.map) continue;
    const gone = c.map.filter((/** @type {any} */ m) => m.to === name && lost(m));
    if (!gone.length) continue;
    dropped.push(...gone.map((/** @type {any} */ m) => `control “${c.name}”'s mapping to ${m.to} #${m.id}`));
    c.map = c.map.filter((/** @type {any} */ m) => !gone.includes(m));
    if (!c.map.length) delete c.map;
  }
  return { chain: out, dropped };
}

// ---------------------------------------------------------------- references

/** @param {{ control: any, map: any }} t */
const describeMap = ({ control, map }) => `control “${control.name}”'s mapping to ${map.to} #${map.id}`;

/** @param {Record<string, any>} f */
function describeFixed(f) {
  return `the fixed value of ${f.node} #${f.id}`;
}

/** @param {ChainJson} chain @param {'fixed' | 'start'} field @param {any[]} list */
function setList(chain, field, list) {
  if (list.length) chain[field] = list;
  else delete chain[field];
}

/**
 * Drops what names any of the given nodes.
 * @param {ChainJson} chain @param {Set<string>} names
 * @returns {string[]}
 */
function dropReferences(chain, names) {
  /** @type {string[]} */
  const dropped = [];
  for (const field of /** @type {const} */ (['fixed', 'start'])) {
    const keep = [];
    for (const e of chain[field] ?? []) {
      if (names.has(e.node)) dropped.push(`the ${field === 'fixed' ? 'fixed' : 'starting'} value of ${e.node} #${e.id}`);
      else keep.push(e);
    }
    setList(chain, field, keep);
  }
  for (const c of chain.controls ?? []) {
    if (!c.map) continue;
    const keep = [];
    for (const m of c.map) {
      if (names.has(m.to)) dropped.push(`control “${c.name}”'s mapping to ${m.to} #${m.id}`);
      else keep.push(m);
    }
    if (keep.length) c.map = keep;
    else delete c.map;
  }
  for (const field of ['envelope', 'pulse']) {
    if (names.has(chain[field])) {
      dropped.push(`the LED's ${field} node, ${chain[field]}`);
      delete chain[field];
    }
  }
  return dropped;
}

/** @param {ChainJson} chain @param {string} from @param {string} to */
function renameReferences(chain, from, to) {
  for (const e of [...(chain.fixed ?? []), ...(chain.start ?? [])]) if (e.node === from) e.node = to;
  for (const c of chain.controls ?? []) for (const m of c.map ?? []) if (m.to === from) m.to = to;
  for (const field of ['envelope', 'pulse']) if (chain[field] === from) chain[field] = to;
}

/** @param {NodeJson} block @param {NodePath} path */
const blockName = (block, path) => (path.length ? block.as : 'root');

/**
 * A branch setting's branch, or -1 for a setting that is not one.
 * @param {number} id
 */
export function branchOf(id) {
  if (id >= BlockSetting.BRANCH_GAIN && id < BlockSetting.BRANCH_GAIN + MAX_BRANCH_SETTINGS) return id - BlockSetting.BRANCH_GAIN;
  if (id >= BlockSetting.WET_ONLY && id < BlockSetting.WET_ONLY + MAX_BRANCH_SETTINGS) return id - BlockSetting.WET_ONLY;
  return -1;
}

/**
 * Moves a parallel block's branch settings for branches from `from` on by
 * `by`, after a branch is added or taken away.
 * @param {ChainJson} chain @param {NodeJson} block @param {NodePath} path @param {number} from @param {number} by
 */
function shiftBranchSettings(chain, block, path, from, by) {
  if (nodeKind(block) !== 'parallel') return;
  const name = blockName(block, path);
  for (const f of chain.fixed ?? []) {
    if (f.node === name && branchOf(f.id) >= from) f.id += by;
  }
  for (const c of chain.controls ?? []) {
    for (const m of c.map ?? []) if (m.to === name && branchOf(m.id) >= from) m.id += by;
  }
}

/** Swaps a split's side levels, and the mappings to them. @param {ChainJson} chain @param {string} name The split's */
function swapSideLevels(chain, name) {
  const left = BlockSetting.BRANCH_GAIN;
  /** @param {{ id: number }} e */
  const swap = (e) => { if (e.id === left || e.id === left + 1) e.id = 2 * left + 1 - e.id; };
  for (const f of chain.fixed ?? []) if (f.node === name) swap(f);
  for (const c of chain.controls ?? []) for (const m of c.map ?? []) if (m.to === name) swap(m);
}

/**
 * Takes out a parallel or split block's settings for one branch, and the
 * mappings that set them, returning both.
 * @param {ChainJson} chain @param {NodeJson} block @param {NodePath} path @param {number} branch
 * @returns {{ fixed: any[], maps: { control: any, index: number, map: any }[] }}
 */
function takeBranchSettings(chain, block, path, branch) {
  if (nodeKind(block) !== 'parallel' && nodeKind(block) !== 'split') return { fixed: [], maps: [] };
  const name = blockName(block, path);
  const taken = [];
  const keep = [];
  for (const f of chain.fixed ?? []) {
    if (f.node === name && branchOf(f.id) === branch) taken.push(f);
    else keep.push(f);
  }
  if (chain.fixed) chain.fixed = keep;
  /** @type {{ control: any, index: number, map: any }[]} */
  const maps = [];
  for (const control of chain.controls ?? []) {
    const gone = (/** @type {any} */ m) => m.to === name && branchOf(m.id) === branch;
    (control.map ?? []).forEach((/** @type {any} */ map, /** @type {number} */ index) => { if (gone(map)) maps.push({ control, index, map }); });
    if (control.map) control.map = control.map.filter((/** @type {any} */ m) => !gone(m));
    if (control.map && !control.map.length) delete control.map;
  }
  return { fixed: taken, maps };
}

/** @param {ChainJson} chain @param {NodeJson} block @param {NodePath} path @param {number} branch */
function dropBranchSettings(chain, block, path, branch) {
  const taken = takeBranchSettings(chain, block, path, branch);
  if (chain.fixed && !chain.fixed.length) delete chain.fixed;
  return [...taken.fixed.map((f) => `${describeFixed(f)}, a setting of the branch removed`), ...taken.maps.map(describeMap)];
}

// ---------------------------------------------------------------- controls

/** The lowest control ID the chain does not use. @param {ChainJson} chain */
export function nextControlId(chain) {
  const ids = new Set((chain.controls ?? []).map((/** @type {any} */ c) => c.id));
  for (let id = 0; id < 128; id++) if (!ids.has(id)) return id;
  return -1;
}

/**
 * Adds a control at the end, or at `index`.
 * @param {ChainJson} chain @param {Record<string, any>} control @param {number} [index]
 */
export function addControl(chain, control, index) {
  const out = clone(chain);
  const controls = out.controls ?? (out.controls = []);
  if (controls.some((/** @type {any} */ c) => c.id === control.id)) throw new RangeError(`control ID ${control.id} is already used`);
  controls.splice(index ?? controls.length, 0, structuredClone(control));
  return out;
}

/**
 * Replaces a control. If its ID changes, what refers to the old ID follows.
 * @param {ChainJson} chain @param {number} id @param {Record<string, any>} control
 */
export function replaceControl(chain, id, control) {
  const out = clone(chain);
  const controls = out.controls ?? [];
  const i = controls.findIndex((/** @type {any} */ c) => c.id === id);
  if (i < 0) throw new RangeError(`no control ${id}`);
  if (control.id !== id && controls.some((/** @type {any} */ c) => c.id === control.id)) {
    throw new RangeError(`control ID ${control.id} is already used`);
  }
  controls[i] = structuredClone(control);
  if (control.id !== id) renameControlReferences(out, id, control.id);
  return out;
}

/** @param {ChainJson} chain @param {number} from @param {number} to */
function renameControlReferences(chain, from, to) {
  if (chain.tempo === from) chain.tempo = to;
  for (const c of chain.controls ?? []) {
    if (c.modeToggle === from) c.modeToggle = to;
    if (c.tempoLink === from) c.tempoLink = to;
    for (const m of c.map ?? []) if (m.when?.control === from) m.when.control = to;
  }
}

/**
 * Takes a control away, with its mappings and anything that refers to it:
 * the chain's tempo control, a time control's mode toggle or tempo link, and
 * mappings that apply only on one of its options.
 * @param {ChainJson} chain @param {number} id
 * @returns {EditResult}
 */
export function removeControl(chain, id) {
  const out = clone(chain);
  const controls = out.controls ?? [];
  const i = controls.findIndex((/** @type {any} */ c) => c.id === id);
  if (i < 0) throw new RangeError(`no control ${id}`);
  const [gone] = controls.splice(i, 1);
  /** @type {string[]} */
  const dropped = (gone.map ?? []).map((/** @type {any} */ m) => `its mapping to ${m.to} #${m.id}`);
  if (out.tempo === id) { delete out.tempo; dropped.push('the chain’s tempo control'); }
  for (const c of controls) {
    if (c.modeToggle === id) {
      delete c.modeToggle;
      dropped.push(`control “${c.name}”'s mode toggle`);
      // A tempo link needs a mode toggle (chain-json.md).
      if (c.tempoLink !== undefined) { delete c.tempoLink; dropped.push(`control “${c.name}”'s tempo link, which needs a mode toggle`); }
    }
    if (c.tempoLink === id) { delete c.tempoLink; dropped.push(`control “${c.name}”'s tempo link`); }
    if (c.map) {
      const keep = c.map.filter((/** @type {any} */ m) => m.when?.control !== id);
      if (keep.length !== c.map.length) dropped.push(`${c.map.length - keep.length} of control “${c.name}”'s mappings, which applied on one of its options`);
      if (keep.length) c.map = keep;
      else delete c.map;
    }
  }
  if (!controls.length) delete out.controls;
  return { chain: out, dropped };
}

/**
 * Moves a control to another place in the list (the pedal's order).
 * @param {ChainJson} chain @param {number} id @param {number} index
 */
export function moveControl(chain, id, index) {
  const out = clone(chain);
  const controls = out.controls ?? [];
  const i = controls.findIndex((/** @type {any} */ c) => c.id === id);
  if (i < 0) throw new RangeError(`no control ${id}`);
  const [c] = controls.splice(i, 1);
  controls.splice(Math.max(0, Math.min(index, controls.length)), 0, c);
  return out;
}

/** A control's kinds, as chain-json.md names them. */
export const ControlKinds = Object.freeze(['value', 'enum', 'time', 'integer']);

/**
 * Everything wrong with one control as part of a chain, in plain words, with
 * the chain's name and the control's ID taken off the front. It is checked in
 * place of the control with ID `replacing` (added at the end if there is
 * none), with chain-json.md's rules (`compileChain`), so the rules are written
 * once.
 * @param {ChainJson} chain @param {Record<string, any>} control @param {number} [replacing]
 * @returns {string[]}
 */
export function controlProblems(chain, control, replacing = control.id) {
  const controls = [...(chain.controls ?? [])];
  const i = controls.findIndex((c) => c.id === replacing);
  if (i >= 0) controls[i] = control;
  else controls.push(control);
  const { problems } = compileChain({ ...chain, controls });
  const own = problems.filter((p) => p.control === control.id || (p.control === undefined && p.text.includes(`control ${control.id}`)));
  return own.map((p) => p.text.replace(/^Chain(?: “[^”]*”)?: /, '').replace(/^control -?\d+[^:,]*(?:: |, )/, ''));
}

/**
 * A new control of a kind, with the next free ID and the least it needs.
 * Its range is only a start for the user to change.
 * @param {ChainJson} chain @param {string} kind One of ControlKinds
 */
export function newControl(chain, kind) {
  const id = nextControlId(chain);
  if (id < 0) throw new RangeError('a chain has at most 128 control IDs');
  const name = `Control ${id + 1}`;
  if (kind === 'enum') return { id, name, kind, options: ['Option 1', 'Option 2'], default: 0 };
  if (kind === 'integer') return { id, name, kind, min: 0, max: 10, default: 0 };
  if (kind === 'time') return { id, name, kind, min: 1, max: 1000, default: 500 };
  return { id, name, min: 0, max: 1, default: 0.5 };
}

/**
 * A control changed to another kind, with the fields that kind may not have
 * taken away and its numbers made to fit.
 * @param {Record<string, any>} control @param {string} kind One of ControlKinds
 * @returns {{ control: Record<string, any>, cleared: string[] }}
 */
export function changeControlKind(control, kind) {
  const out = structuredClone(control);
  /** @type {string[]} */
  const cleared = [];
  const was = out.kind ?? 'value';
  if (kind === 'value') delete out.kind;
  else out.kind = kind;
  if (kind !== 'time') {
    for (const [f, what] of [['tempoName', 'its tempo-mode name'], ['modeToggle', 'its mode toggle'], ['tempoLink', 'its tempo link']]) {
      if (f in out) { delete out[f]; cleared.push(what); }
    }
  }
  if (kind === 'enum') {
    if (was !== 'enum') {
      out.options = ['Option 1', 'Option 2'];
      out.default = 0;
      delete out.min;
      delete out.max;
      cleared.push('its range');
    }
  } else {
    if (was === 'enum') {
      const n = (out.options ?? []).length;
      out.min = 0;
      out.max = Math.max(1, n - 1);
      if ((out.options ?? []).length) cleared.push('its options');
      delete out.options;
      if ('wrap' in out) delete out.wrap;
    }
    if (kind === 'integer') {
      out.min = Math.ceil(out.min);
      out.max = Math.max(out.min, Math.floor(out.max));
      out.default = Math.min(out.max, Math.max(out.min, Math.round(out.default)));
    }
  }
  return { control: out, cleared };
}

/**
 * A control with one of its mappings set: replaced at `index`, or added at
 * the end when `index` is the number of mappings.
 * @param {Record<string, any>} control @param {number} index @param {Record<string, any>} mapping
 */
export function setMapping(control, index, mapping) {
  const out = structuredClone(control);
  const map = out.map ?? [];
  if (index < 0 || index > map.length) throw new RangeError(`no mapping ${index + 1}`);
  map[index] = structuredClone(mapping);
  out.map = map;
  return out;
}

/** @param {Record<string, any>} control @param {number} index */
export function removeMapping(control, index) {
  const out = structuredClone(control);
  const map = out.map ?? [];
  if (index < 0 || index >= map.length) throw new RangeError(`no mapping ${index + 1}`);
  map.splice(index, 1);
  if (map.length) out.map = map;
  else delete out.map;
  return out;
}

/**
 * Moves a mapping; the order matters, as a later mapping to the same
 * parameter wins.
 * @param {Record<string, any>} control @param {number} from @param {number} to
 */
export function moveMapping(control, from, to) {
  const out = structuredClone(control);
  const map = out.map ?? [];
  if (from < 0 || from >= map.length) throw new RangeError(`no mapping ${from + 1}`);
  const [m] = map.splice(from, 1);
  map.splice(Math.max(0, Math.min(to, map.length)), 0, m);
  return out;
}

/**
 * What a mapping writes across its control's range, before the pedal clamps
 * it to the target's range (protocol, "Chain record"). Null when there is no
 * bound: a reciprocal mapping whose control can be 0 or cross it (the pedal
 * skips it at 0, and it grows without limit near 0).
 * @param {Record<string, any>} mapping @param {Record<string, any>} control
 * @returns {{ low: number, high: number } | null}
 */
export function mappingRange(mapping, control) {
  const enumerated = (control.kind ?? 'value') === 'enum';
  const lo = enumerated ? 0 : control.min;
  const hi = enumerated ? (control.options ?? []).length - 1 : control.max;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  const scale = mapping.scale ?? 1;
  const offset = mapping.offset ?? 0;
  /** @param {number} x */
  const at = (mapping.kind ?? 'linear') === 'reciprocal' ? (x) => offset + scale / x : (x) => offset + scale * x;
  if ((mapping.kind ?? 'linear') === 'reciprocal' && lo <= 0 && hi >= 0) return null;
  const a = at(lo);
  const b = at(hi);
  return { low: Math.min(a, b), high: Math.max(a, b) };
}

// ---------------------------------------------------------------- values

/**
 * Sets a fixed or starting value, replacing one for the same parameter.
 * @param {ChainJson} chain @param {'fixed' | 'start'} field @param {string} node @param {number} id @param {number} value
 */
export function setValue(chain, field, node, id, value) {
  const out = clone(chain);
  const list = out[field] ?? [];
  const i = list.findIndex((/** @type {any} */ e) => e.node === node && e.id === id);
  const entry = { node, id, value };
  if (i >= 0) list[i] = { ...list[i], ...entry };
  else list.push(entry);
  out[field] = list;
  return out;
}

/** @param {ChainJson} chain @param {'fixed' | 'start'} field @param {string} node @param {number} id */
export function removeValue(chain, field, node, id) {
  const out = clone(chain);
  setList(out, field, (out[field] ?? []).filter((/** @type {any} */ e) => !(e.node === node && e.id === id)));
  return out;
}

// ---------------------------------------------------------------- sounds

/**
 * How node numbers change between two versions of a chain, matching nodes by
 * name: each old number to its new one, or null for a node that is gone.
 * @param {ChainJson} before @param {ChainJson} after
 * @returns {Map<number, number | null>}
 */
export function nodeNumberChanges(before, after) {
  /** @type {Map<string, number>} */
  const now = new Map();
  for (const e of walk(after)) if (e.name !== undefined) now.set(e.name, e.number);
  /** @type {Map<number, number | null>} */
  const changes = new Map();
  for (const e of walk(before)) changes.set(e.number, e.name === undefined ? null : now.get(e.name) ?? null);
  return changes;
}

/**
 * A sound's values renumbered for an edited chain. Values on a node that is
 * gone, or on a control (node 0) that is gone, are dropped and counted.
 * @param {Sound} sound @param {Map<number, number | null>} changes From nodeNumberChanges()
 * @param {Set<number>} controlIds The edited chain's control IDs
 * @returns {{ sound: Sound, dropped: number }}
 */
export function renumberSound(sound, changes, controlIds) {
  let dropped = 0;
  const values = [];
  for (const v of sound.values) {
    const node = changes.get(v.node);
    if (node === null || node === undefined || (node === 0 && !controlIds.has(v.id))) dropped++;
    else values.push({ ...v, node });
  }
  return { sound: { ...sound, values }, dropped };
}

// ---------------------------------------------------------------- checks

/**
 * @typedef {object} CheckContext
 * @property {{ maxNodes: number, maxMappings: number }} [limits] From LIMITS
 * @property {Map<string, EffectType>} [types] Descriptions of the effect types read so far
 * @property {Set<string>} [knownKeys] Every effect type key the pedal has (COSTS table 0)
 * @property {import('./panel.js').Panel | null} [panel] The pedal's knobs and rows, from INFO
 */

/**
 * Knobs that two or more of a chain's controls share, as warnings: the
 * protocol (version 13) allows it, and the pedal moves each, but it is
 * seldom meant.
 * @param {ChainJson} chain
 * @returns {string[]}
 */
export function sharedKnobWarnings(chain) {
  /** @type {Map<number, string[]>} */
  const on = new Map();
  for (const c of /** @type {any[]} */ (chain.controls ?? [])) {
    const k = c?.knob?.index;
    if (!Number.isInteger(k)) continue;
    on.set(k, [...(on.get(k) ?? []), String(c.name)]);
  }
  return [...on].filter(([, names]) => names.length > 1).sort((a, b) => a[0] - b[0])
    .map(([k, names]) => `Chain “${chain.name ?? chain.key}”: ${names.slice(0, -1).join(', ')} and ${names.at(-1)} are all on ${knobLabel(k)}. The pedal moves each, taking each up only when the knob reaches its value.`
      .replace(' are all on', names.length === 2 ? ' are both on' : ' are all on'));
}

/**
 * Everything wrong with a chain, in plain words: what chainc.py and the
 * pedal's decoder refuse, the pedal's own limits, and, for the effect types
 * described, that fixed values, starting values and mappings name real
 * parameters and starting values are in range. A type not yet described is
 * not checked; a key the pedal does not have is a problem.
 *
 * Not checked, because the protocol does not say: the ranges of a block's
 * settings (apart from wet only, which is 1 for wet only), and which of an
 * effect's parameters is a tempo effect's tempo.
 * @param {ChainJson} chain @param {CheckContext} [ctx]
 * @returns {Problem[]}
 */
export function chainProblems(chain, ctx = {}) {
  const compiled = compileChain(chain);
  const problems = [...compiled.problems];
  if (!compiled.record) return problems;
  const rec = compiled.record;
  const label = `Chain “${rec.key}”: `;
  /** @param {string} text @param {{ node?: string, control?: number }} [at] */
  const fail = (text, at = {}) => problems.push({ text: label + text, ...at });

  if (ctx.limits) {
    if (rec.nodes.length > ctx.limits.maxNodes) fail(`it has ${rec.nodes.length} nodes; the pedal takes at most ${ctx.limits.maxNodes}`);
    if (rec.mappings.length > ctx.limits.maxMappings) {
      fail(`it has ${rec.mappings.length} mappings; the pedal takes at most ${ctx.limits.maxMappings}`);
    }
  }

  if (ctx.panel) {
    const { knobs, rowLimit } = ctx.panel;
    for (const c of rec.controls) {
      if (c.displayRow < 254 && c.displayRow >= rowLimit) {
        fail(`${c.name}: it is on display row ${c.displayRow + 1}, but the pedal has ${rowLimit} row${rowLimit === 1 ? '' : 's'} of parameters`, { control: c.id });
      }
      if (c.binding === 1 && c.control >= knobs) {
        fail(`${c.name}: it is on ${knobLabel(c.control)}, but the pedal has ${knobs} knob${knobs === 1 ? '' : 's'}${knobs ? ` (${knobLabel(0)} to ${knobLabel(knobs - 1)})` : ''}`, { control: c.id });
      }
    }
  }

  const entries = walk(chain);
  /** @param {number} n */
  const nameOf = (n) => entries[n]?.name ?? `node ${n}`;
  /** @param {number} n */
  const typeOf = (n) => {
    const node = rec.nodes[n];
    return node.kind === 0 ? ctx.types?.get(node.key ?? '') : undefined;
  };
  for (const [n, node] of rec.nodes.entries()) {
    if (node.kind === 0 && ctx.knownKeys && !ctx.knownKeys.has(node.key ?? '')) {
      fail(`${nameOf(n)}: the pedal has no effect type “${node.key}”`, { node: nameOf(n) });
    }
  }

  /**
   * @param {number} node @param {number} id @param {string} what
   * @returns {import('../link/messages.js').ParamRecord | null | undefined} The parameter, null if
   *   it is a problem, undefined if it cannot be checked
   */
  const target = (node, id, what) => {
    const at = { node: nameOf(node) };
    if (rec.nodes[node].kind !== 0) {
      const block = entries[node].node;
      const kind = nodeKind(block);
      if (!settingRange(kind, id, /** @type {NodeJson[]} */ (childrenOf(block)).length)) fail(`${what}: a ${kind} block has no setting ${id}`, at);
      return undefined;
    }
    const type = typeOf(node);
    if (!type) return undefined;
    const p = type.params.get(id);
    if (!p) { fail(`${what}: ${type.name} (${nameOf(node)}) has no parameter ${id}`, at); return null; }
    return p;
  };

  for (const f of rec.fixed) {
    const what = `the fixed value of ${nameOf(f.node)} #${f.id}`;
    target(f.node, f.id, what);
    if (branchOf(f.id) >= 0 && f.id >= BlockSetting.WET_ONLY && rec.nodes[f.node].kind === 2 && f.value !== 0 && f.value !== 1) {
      fail(`${what}: wet only is 0 or 1`, { node: nameOf(f.node) });
    }
    if (f.id === BlockSetting.MIX_TO_MONO && nodeKind(entries[f.node].node) === 'split' && f.value !== 0 && f.value !== 1) {
      fail(`${what}: mix to mono is 0 or 1`, { node: nameOf(f.node) });
    }
  }
  const setByChain = new Set([...rec.fixed, ...rec.mappings].map((e) => `${e.node}/${e.id}`));
  for (const s of rec.starts) {
    const what = `the starting value of ${nameOf(s.node)} #${s.id}`;
    if (rec.nodes[s.node].kind !== 0) { fail(`${what}: a starting value is for an effect's parameter`, { node: nameOf(s.node) }); continue; }
    const p = target(s.node, s.id, what);
    if (setByChain.has(`${s.node}/${s.id}`)) fail(`${what}: the chain sets that parameter itself`, { node: nameOf(s.node) });
    if (p && !valueFits(p, s.value)) {
      fail(`${what}: ${s.value} is outside ${p.name}'s range, ${p.min} to ${p.max}${p.kind === 1 || p.kind === 3 ? ', whole numbers' : ''}`, { node: nameOf(s.node) });
    }
  }
  for (const m of rec.mappings) {
    target(m.node, m.id, `control ${m.control}'s mapping to ${nameOf(m.node)} #${m.id}`);
  }
  return problems;
}

/**
 * Effect type keys a chain uses, to describe before checking it.
 * @param {ChainJson} chain
 */
export function typeKeys(chain) {
  return new Set(walk(chain).filter((e) => nodeKind(e.node) === 'effect').map((e) => e.node.effect));
}

/** The node limits of the JSON form, for an editor's palette. */
export const limits = ChainJsonLimits;

// ---------------------------------------------------------------- drag and drop

/**
 * A row of the chain editor's tree, as laid out on the page.
 * @typedef {object} TreeRow
 * @property {NodePath} path
 * @property {'effect' | BlockKind} kind
 * @property {number} childCount For a block
 * @property {boolean} [side] Whether it is a direct side of a split
 * @property {number} top
 * @property {number} bottom
 */

/**
 * Where a node dropped at height `y` lands: before or after the row under
 * the pointer, or at the end of a block when over the middle of its row. The
 * root can only be dropped into. A split takes nodes only inside its sides:
 * a node dropped anywhere on a side that is a block goes to its end, and one
 * dropped on a side that is an effect goes before or after it (the parent
 * given is then the effect, which insertNode() and moveNode() put in a series
 * block). Null where it may not land: on itself, anywhere inside it, or on a
 * split that is the root.
 * @param {TreeRow[]} rows In page order
 * @param {number} y
 * @param {NodePath | null} from The node being moved, or null for a new one
 * @returns {{ parent: NodePath, index: number, row: number, where: 'before' | 'after' | 'into' } | null}
 */
export function dropPlace(rows, y, from) {
  if (!rows.length) return null;
  let i = rows.findIndex((r) => y < r.bottom);
  if (i < 0) i = rows.length - 1;
  const r = rows[i];
  const third = (r.bottom - r.top) / 3;
  /** @type {'before' | 'after' | 'into'} */
  let where;
  if (r.kind === 'split' && !r.path.length) return null;
  if (r.side) where = r.kind === 'effect' ? (y < (r.top + r.bottom) / 2 ? 'before' : 'after') : 'into';
  else if (r.kind !== 'effect' && r.kind !== 'split' && (r.path.length === 0 || (y >= r.top + third && y <= r.bottom - third))) where = 'into';
  else where = y < (r.top + r.bottom) / 2 ? 'before' : 'after';
  const parent = where === 'into' || r.side ? r.path : r.path.slice(0, -1);
  const index = where === 'into' ? r.childCount : r.side ? (where === 'after' ? 1 : 0) : r.path[r.path.length - 1] + (where === 'after' ? 1 : 0);
  if (from) {
    const inside = parent.length >= from.length && from.every((v, k) => parent[k] === v);
    if (inside) return null;
    // Dropping a node next to itself changes nothing.
    const sameParent = parent.length === from.length - 1 && parent.every((v, k) => from[k] === v);
    const at = from[from.length - 1];
    if (sameParent && (index === at || index === at + 1)) return null;
  }
  return { parent, index, row: i, where };
}
