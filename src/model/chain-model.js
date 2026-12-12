// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { knobLabel } from './panel.js';
import { ChainJsonLimits, compileChain, uniqueName } from './chain-json.js';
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

/** A parallel block's settings: IDs on its node (protocol, "Chain record"). */
export const BlockSetting = Object.freeze({ DRY_LEVEL: 128, BRANCH_GAIN: 144, WET_ONLY: 176 });
/** Branches the settings' IDs leave room for (144 + branch up to 175). */
const MAX_BRANCH_SETTINGS = 32;

/** @param {NodeJson} node @returns {'effect' | 'series' | 'parallel'} */
export function nodeKind(node) {
  if ('effect' in node) return 'effect';
  return 'series' in node ? 'series' : 'parallel';
}

/** @param {NodeJson} node @returns {NodeJson[] | null} */
export function childrenOf(node) {
  if ('series' in node) return node.series;
  if ('parallel' in node) return node.parallel;
  return null;
}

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
 * names follow the type key, or series_1 and parallel_1 for blocks.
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
/** A new block holding the given nodes. @param {'series' | 'parallel'} kind @param {NodeJson[]} children */
export const blockNode = (kind, children) => ({ [kind]: children });

/**
 * Puts a node (and anything in it) into a block. The new nodes are named.
 * @param {ChainJson} chain @param {NodePath} parentPath @param {number} index @param {NodeJson} node
 * @returns {ChainJson}
 */
export function insertNode(chain, parentPath, index, node) {
  const out = clone(chain);
  const parent = nodeAt(out, parentPath);
  const children = childrenOf(parent);
  if (!children) throw new RangeError('an effect holds no other nodes');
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
 * block's settings for later branches move down with them.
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
  const [gone] = children.splice(index, 1);
  const goneNames = new Set(walk({ tree: gone }).map((e) => e.node.as).filter(Boolean));
  const dropped = dropReferences(out, goneNames);
  dropped.push(...dropBranchSettings(out, parent, parentPath, index));
  shiftBranchSettings(out, parent, parentPath, index + 1, -1);
  // A block may not be empty, so a block left with nothing goes too (but
  // never the root, which shows as a problem instead).
  if (!children.length && parentPath.length) {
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
 * the root.
 * @param {ChainJson} chain @param {NodePath} path
 * @returns {EditResult}
 */
export function unwrapNode(chain, path) {
  const out = withNames(chain);
  const block = nodeAt(out, path);
  const inner = childrenOf(block);
  if (!inner) throw new RangeError('an effect is not a block');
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
  dropped.push(...dropBranchSettings(out, parent, parentPath, index));
  children.splice(index, 1, ...inner);
  shiftBranchSettings(out, parent, parentPath, index + 1, inner.length - 1);
  return { chain: out, dropped };
}

// ---------------------------------------------------------------- block settings

/**
 * A parallel block's settings, with their ranges and defaults. These are in
 * DaisyFX docs/design/chains.md ("Block parameters"); the protocol document
 * gives only their IDs.
 */
export const BlockSettingRange = Object.freeze({
  dryLevel: { min: 0, max: 1, default: 1 },
  branchGain: { min: 0, max: 2, default: 1 },
  wetOnly: { min: 0, max: 1, default: 0 },
});

/**
 * A parallel block's settings as the chain sets them, defaults filled in.
 * @param {ChainJson} chain @param {NodePath} path
 * @returns {{ dryLevel: number, branches: { gain: number, wetOnly: boolean }[] } | null} Null for a series block or an effect
 */
export function blockSettings(chain, path) {
  const block = nodeAt(chain, path);
  if (nodeKind(block) !== 'parallel') return null;
  const name = blockName(block, path);
  /** @param {number} id @param {number} dflt */
  const get = (id, dflt) => (chain.fixed ?? []).find((/** @type {any} */ f) => f.node === name && f.id === id)?.value ?? dflt;
  return {
    dryLevel: get(BlockSetting.DRY_LEVEL, BlockSettingRange.dryLevel.default),
    branches: block.parallel.map((/** @type {NodeJson} */ _, i) => ({
      gain: get(BlockSetting.BRANCH_GAIN + i, BlockSettingRange.branchGain.default),
      wetOnly: get(BlockSetting.WET_ONLY + i, BlockSettingRange.wetOnly.default) === 1,
    })),
  };
}

/**
 * Sets one of a parallel block's settings, as a fixed value; set back to its
 * default, the fixed value is removed.
 * @param {ChainJson} chain @param {NodePath} path @param {number} id @param {number} value
 * @returns {ChainJson}
 */
export function setBlockSetting(chain, path, id, value) {
  const named = path.length ? withNames(chain) : chain;
  const block = nodeAt(named, path);
  if (nodeKind(block) !== 'parallel') throw new RangeError('only a parallel block has settings');
  const range = id === BlockSetting.DRY_LEVEL ? BlockSettingRange.dryLevel
    : branchOf(id) < 0 || branchOf(id) >= block.parallel.length ? null
      : id >= BlockSetting.WET_ONLY ? BlockSettingRange.wetOnly : BlockSettingRange.branchGain;
  if (!range) throw new RangeError(`a parallel block has no setting ${id}`);
  if (!(value >= range.min && value <= range.max)) throw new RangeError(`${value} is outside ${range.min} to ${range.max}`);
  const name = blockName(block, path);
  return value === range.default ? removeValue(named, 'fixed', name, id) : setValue(named, 'fixed', name, id, value);
}

/**
 * Moves a node (and anything in it) to another place, keeping what names it.
 * A parallel block's settings for the moved branch go with it when it moves
 * within that block, and are dropped when it leaves.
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
  const [node] = children.splice(fromIndex, 1);
  const carried = takeBranchSettings(out, parent, fromParent, fromIndex);
  shiftBranchSettings(out, parent, fromParent, fromIndex + 1, -1);

  // The destination's path may pass through the old place's later siblings.
  const dest = [...toParent];
  if (dest.length > fromParent.length && fromParent.every((v, i) => dest[i] === v) && dest[fromParent.length] > fromIndex) {
    dest[fromParent.length] -= 1;
  }
  const target = nodeAt(out, dest);
  const targetChildren = childrenOf(target);
  if (!targetChildren) throw new RangeError('an effect holds no other nodes');
  const at = sameParent && index > fromIndex ? index - 1 : index;
  if (at < 0 || at > targetChildren.length) throw new RangeError(`no place ${index} in that block`);
  targetChildren.splice(at, 0, node);
  shiftBranchSettings(out, target, dest, at, +1);
  /** @type {string[]} */
  let dropped = [];
  if (sameParent) {
    for (const f of carried) out.fixed.push({ ...f, id: f.id - fromIndex + at });
  } else if (carried.length) {
    dropped = carried.map((f) => `${describeFixed(f)}, which belonged to the branch that moved out of its block`);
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
 * Turns a series block into a parallel one or back. A parallel block's
 * settings are dropped when it becomes a series block.
 * @param {ChainJson} chain @param {NodePath} path @param {'series' | 'parallel'} kind
 * @returns {EditResult}
 */
export function setBlockKind(chain, path, kind) {
  const out = clone(chain);
  const node = nodeAt(out, path);
  const was = nodeKind(node);
  if (was === 'effect') throw new RangeError('an effect is not a block');
  if (was === kind) return { chain, dropped: [] };
  const children = node[was];
  delete node[was];
  node[kind] = children;
  /** @type {string[]} */
  let dropped = [];
  if (kind === 'series') {
    const name = path.length ? node.as : 'root';
    const keep = [];
    for (const f of out.fixed ?? []) {
      if (f.node === name && f.id >= BlockSetting.DRY_LEVEL) dropped.push(`${describeFixed(f)}, a parallel block's setting`);
      else keep.push(f);
    }
    setList(out, 'fixed', keep);
  }
  return { chain: out, dropped };
}

// ---------------------------------------------------------------- references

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
}

/**
 * Takes out a parallel block's settings for one branch, returning them.
 * @param {ChainJson} chain @param {NodeJson} block @param {NodePath} path @param {number} branch
 */
function takeBranchSettings(chain, block, path, branch) {
  if (nodeKind(block) !== 'parallel') return [];
  const name = blockName(block, path);
  const taken = [];
  const keep = [];
  for (const f of chain.fixed ?? []) {
    if (f.node === name && branchOf(f.id) === branch) taken.push(f);
    else keep.push(f);
  }
  if (chain.fixed) chain.fixed = keep;
  return taken;
}

/** @param {ChainJson} chain @param {NodeJson} block @param {NodePath} path @param {number} branch */
function dropBranchSettings(chain, block, path, branch) {
  const taken = takeBranchSettings(chain, block, path, branch);
  if (chain.fixed && !chain.fixed.length) delete chain.fixed;
  return taken.map((f) => `${describeFixed(f)}, a setting of the branch removed`);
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
    const { knobs, displayRows } = ctx.panel;
    for (const c of rec.controls) {
      if (c.displayRow < 254 && c.displayRow >= displayRows) {
        fail(`${c.name}: it is on display row ${c.displayRow + 1}, but the pedal shows ${displayRows} row${displayRows === 1 ? '' : 's'} of parameters`, { control: c.id });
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
      const children = rec.nodes.filter((x) => x.parent === node).length;
      const isParallel = rec.nodes[node].kind === 2;
      const branch = branchOf(id);
      const ok = isParallel && (id === BlockSetting.DRY_LEVEL || (branch >= 0 && branch < children));
      if (!ok) fail(`${what}: a ${isParallel ? 'parallel' : 'series'} block has no setting ${id}`, at);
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
 * @property {'effect' | 'series' | 'parallel'} kind
 * @property {number} childCount For a block
 * @property {number} top
 * @property {number} bottom
 */

/**
 * Where a node dropped at height `y` lands: before or after the row under
 * the pointer, or at the end of a block when over the middle of its row. The
 * root can only be dropped into. Null where it may not land: on itself or
 * anywhere inside it.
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
  if (r.kind !== 'effect' && (r.path.length === 0 || (y >= r.top + third && y <= r.bottom - third))) where = 'into';
  else where = y < (r.top + r.bottom) / 2 ? 'before' : 'after';
  const parent = where === 'into' ? r.path : r.path.slice(0, -1);
  const index = where === 'into' ? r.childCount : r.path[r.path.length - 1] + (where === 'after' ? 1 : 0);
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
