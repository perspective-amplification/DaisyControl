// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { ChainNodeKind } from '../link/protocol.js';
import { BlockSetting, childrenOf, nodeKind, SIDE_NAMES, walk } from './chain-model.js';
import { nodeNames } from './chain-text.js';

/** @typedef {import('../link/records.js').ChainRecord} ChainRecord */
/** @typedef {import('./effect.js').Effect} Effect */

/**
 * A chain drawn as a block schematic, input on the left: what to draw, and
 * where. A series runs left to right and wraps onto rows to fit a width; a
 * parallel block's branches and a split's sides are lanes, one above another.
 * The places are worked out from the chain, never stored. No DOM code.
 */

/**
 * @typedef {object} DrawNode A node to draw, from either form of a chain
 * @property {string} id
 * @property {'effect' | 'series' | 'parallel' | 'split'} kind
 * @property {string} label
 * @property {DrawNode[]} children
 * @property {boolean} dry For a parallel block: whether the dry signal is, or can be, mixed in
 * @property {boolean} mono For a split: whether its sides are always mixed to mono
 */

/**
 * @typedef {object} Shape
 * @property {'effect' | 'sum' | 'sides' | 'port'} type
 * @property {string | null} id The node it stands for; null for the ports
 * @property {number} x @property {number} y @property {number} w @property {number} h
 * @property {string} label Its full name
 * @property {number[]} [at] For 'sides', where L and R stand, down from y
 */

/** @typedef {[number, number]} Point */

/**
 * @typedef {object} Drawing
 * @property {number} width @property {number} height
 * @property {Shape[]} shapes
 * @property {Point[][]} wires
 * @property {Point[]} dots Where wires join
 * @property {{ x: number, y: number, text: string }[]} notes Words on a wire, centred
 */

/** A part of a drawing, with the heights its signal enters and leaves at. @typedef {Drawing & { in: number, out: number }} Part */

/** Sizes, in pixels. The block, ports and summing node take their forms from SchematicWeb's symbols. */
export const Size = Object.freeze({
  BLOCK_W: 96, BLOCK_H: 44, GAP: 24, LANE_GAP: 18, ROW_GAP: 28, TURN: 12, NODE_W: 28, NODE_PAD: 16, PORT_W: 44, PORT_H: 24, DRY_W: 48, DRY_H: 28, MARGIN: 10,
});

/** @param {Partial<Part>} p @returns {Part} */
const part = (p) => ({ width: 0, height: 0, in: 0, out: 0, shapes: [], wires: [], dots: [], notes: [], ...p });

/** Adds a part to another, moved into place. @param {Part} to @param {Part} p @param {number} dx @param {number} dy */
function put(to, p, dx, dy) {
  to.shapes.push(...p.shapes.map((s) => ({ ...s, x: s.x + dx, y: s.y + dy })));
  to.wires.push(...p.wires.map((w) => w.map((/** @type {Point} */ [x, y]) => /** @type {Point} */ ([x + dx, y + dy]))));
  to.dots.push(...p.dots.map((/** @type {Point} */ [x, y]) => /** @type {Point} */ ([x + dx, y + dy])));
  to.notes.push(...p.notes.map((n) => ({ ...n, x: n.x + dx, y: n.y + dy })));
}

/** A plain wire with a word above it, for a path with no effects. */
const dryWire = () => part({
  width: Size.DRY_W, height: Size.DRY_H, in: Size.DRY_H - 8, out: Size.DRY_H - 8,
  wires: [[[0, Size.DRY_H - 8], [Size.DRY_W, Size.DRY_H - 8]]],
  notes: [{ x: Size.DRY_W / 2, y: Size.DRY_H - 14, text: 'dry' }],
});

/** @param {DrawNode} node @param {number} max The width to keep within, where wrapping can @returns {Part} */
function layNode(node, max) {
  if (node.kind === 'effect') {
    return part({
      width: Size.BLOCK_W, height: Size.BLOCK_H, in: Size.BLOCK_H / 2, out: Size.BLOCK_H / 2,
      shapes: [{ type: 'effect', id: node.id, x: 0, y: 0, w: Size.BLOCK_W, h: Size.BLOCK_H, label: node.label }],
    });
  }
  if (node.kind === 'series') return laySeries(node.children, max);
  return layLanes(node, max);
}

/** Parts side by side, joined by wires, each level with the one before. @param {Part[]} parts @returns {Part} */
function layRow(parts) {
  let line = 0;
  const tops = parts.map((p) => { const top = line - p.in; line = top + p.out; return top; });
  const above = Math.min(...tops);
  const row = part({ in: -above, height: Math.max(...parts.map((p, i) => tops[i] + p.height)) - above });
  parts.forEach((p, i) => {
    if (i) {
      row.wires.push([[row.width, row.out], [row.width + Size.GAP, row.out]]);
      row.width += Size.GAP;
    }
    put(row, p, row.width, tops[i] - above);
    row.width += p.width;
    row.out = tops[i] - above + p.out;
  });
  return row;
}

/** @param {DrawNode[]} children @param {number} max @returns {Part} */
function laySeries(children, max) {
  if (!children.length) return dryWire();
  const all = layRow(children.map((c) => layNode(c, max)));
  if (all.width <= max || children.length === 1) return all;

  const room = max - 2 * Size.TURN;
  /** @type {Part[][]} */
  const rows = [];
  let used = 0;
  for (const p of children.map((c) => layNode(c, room))) {
    if (rows.length && used + Size.GAP + p.width <= room) {
      rows[rows.length - 1].push(p);
      used += Size.GAP + p.width;
    } else {
      rows.push([p]);
      used = p.width;
    }
  }
  const laid = rows.map(layRow);
  const right = Math.max(...laid.map((r) => r.width)) + 2 * Size.TURN;
  const out = part({ width: right });
  let y = 0;
  /** @type {Point[]} */
  let wire = [];
  laid.forEach((r, i) => {
    if (i === 0) wire = [[0, r.in]];
    else {
      // Back to the left, between the two rows.
      const between = y + Size.ROW_GAP / 2;
      y += Size.ROW_GAP;
      wire.push([right, between], [0, between], [0, y + r.in]);
    }
    out.wires.push([...wire, [Size.TURN, y + r.in]]);
    put(out, r, Size.TURN, y);
    wire = [[Size.TURN + r.width, y + r.out], [right, y + r.out]];
    if (i === 0) out.in = r.in;
    out.out = y + r.out;
    y += r.height;
  });
  out.wires.push(wire);
  out.height = y;
  return out;
}

/** A parallel block or a split. @param {DrawNode} node @param {number} max @returns {Part} */
function layLanes(node, max) {
  const split = node.kind === 'split';
  const head = split ? Size.NODE_W + Size.TURN : Size.TURN;
  const tail = Size.TURN + Size.NODE_W;
  const lanes = node.children.map((c) => layNode(c, max - head - tail));
  if (!split && node.dry) lanes.unshift(dryWire());
  if (!lanes.length) return dryWire();

  const out = part({ width: head + Math.max(...lanes.map((l) => l.width)) + tail });
  const end = out.width - Size.NODE_W;
  /** @type {number[]} */
  const ins = [];
  /** @type {number[]} */
  const outs = [];
  // Room for the end nodes to stand past the outer lanes' wires.
  let y = Math.max(0, Size.NODE_PAD - Math.min(lanes[0].in, lanes[0].out));
  for (const l of lanes) {
    put(out, l, head, y);
    ins.push(y + l.in);
    outs.push(y + l.out);
    out.wires.push([[head + l.width, y + l.out], [end, y + l.out]]);
    y += l.height + Size.LANE_GAP;
  }
  // The middle lane, or midway between the two in the middle.
  const middle = (/** @type {number[]} */ ys) => (ys[Math.floor((ys.length - 1) / 2)] + ys[Math.ceil((ys.length - 1) / 2)]) / 2;
  const node_ = (/** @type {number[]} */ ys) => ({ y: ys[0] - Size.NODE_PAD, w: Size.NODE_W, h: ys[ys.length - 1] - ys[0] + 2 * Size.NODE_PAD, id: node.id, label: node.label });
  out.in = middle(ins);
  out.out = middle(outs);
  out.height = Math.max(y - Size.LANE_GAP, ins[ins.length - 1] + Size.NODE_PAD, outs[outs.length - 1] + Size.NODE_PAD);
  if (split) {
    out.shapes.push({ type: 'sides', x: 0, at: ins.map((v) => v - ins[0] + Size.NODE_PAD), ...node_(ins) });
    for (const v of ins) out.wires.push([[Size.NODE_W, v], [head, v]]);
  } else if (ins.length > 1) {
    out.wires.push([[head, ins[0]], [0, ins[0]], [0, ins[ins.length - 1]], [head, ins[ins.length - 1]]]);
    for (const v of ins.slice(1, -1)) out.wires.push([[0, v], [head, v]]);
    out.dots.push([0, out.in], ...ins.slice(1, -1).filter((v) => v !== out.in).map((v) => /** @type {Point} */ ([0, v])));
  } else out.wires.push([[0, ins[0]], [head, ins[0]]]);
  if (split && !node.mono) out.shapes.push({ type: 'sides', x: end, at: outs.map((v) => v - outs[0] + Size.NODE_PAD), ...node_(outs) });
  else out.shapes.push({ type: 'sum', x: end, ...node_(outs) });
  return out;
}

/**
 * The drawing of a chain, its input and output ports included.
 * @param {DrawNode} root
 * @param {number} maxWidth It wraps to stay within this where it can; a block
 * too wide to wrap makes it wider
 * @returns {Drawing}
 */
export function layOut(root, maxWidth) {
  const port = (/** @type {string} */ label) => part({
    width: Size.PORT_W, height: Size.PORT_H, in: Size.PORT_H / 2, out: Size.PORT_H / 2,
    shapes: [{ type: 'port', id: null, x: 0, y: 0, w: Size.PORT_W, h: Size.PORT_H, label }],
  });
  const room = Math.max(Size.BLOCK_W, maxWidth - 2 * (Size.PORT_W + Size.GAP + Size.MARGIN));
  const row = layRow([port('In'), layNode(root, room), port('Out')]);
  const out = part({ width: row.width + 2 * Size.MARGIN, height: row.height + 2 * Size.MARGIN });
  put(out, row, Size.MARGIN, Size.MARGIN);
  const { width, height, shapes, wires, dots, notes } = out;
  return { width, height, shapes, wires, dots, notes };
}

/**
 * A name on up to two lines that fit a block, shortened with an ellipsis if
 * it must be.
 * @param {string} name @param {number} [max] Characters on a line
 */
export function labelLines(name, max = 12) {
  const cut = (/** @type {string} */ s) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
  if (name.length <= max) return [name];
  const words = name.split(/\s+/);
  let first = words.shift() ?? '';
  while (words.length && first.length + 1 + words[0].length <= max) first += ` ${words.shift()}`;
  return words.length ? [cut(first), cut(words.join(' '))] : [cut(first)];
}

/** The signal path in words, for a drawing's description. @param {DrawNode} node @returns {string} */
export function pathText(node) {
  const inner = (/** @type {DrawNode} */ n) => (n.kind === 'series' && n.children.length > 1 ? `(${pathText(n)})` : pathText(n));
  switch (node.kind) {
    case 'effect': return node.label;
    case 'series': return node.children.length ? node.children.map(inner).join(', then ') : 'dry';
    case 'parallel': return `in parallel: ${[...(node.dry ? ['dry'] : []), ...node.children.map(inner)].join(' and ')}`;
    default: return `split: ${node.children.map((c, i) => `${SIDE_NAMES[i]?.toLowerCase()} ${inner(c)}`).join(', ')}${node.mono ? ', mixed to mono' : ''}`;
  }
}

/** The kinds a block can have, by what draws it. @type {Record<string, string>} */
const BLOCK_WORDS = { series: 'Series block', parallel: 'Parallel block', split: 'Split' };

/**
 * A chain in the JSON form, to draw. Each node's id is its name, "root" for
 * the root.
 * @param {Record<string, any>} chain With every node named (`withNames()`)
 * @param {(key: string) => string} nameOf An effect type's name
 * @returns {DrawNode}
 */
export function drawingOfChain(chain, nameOf) {
  const names = new Map(walk(chain).map((e) => [e.node, e.name ?? 'root']));
  const fixed = (/** @type {string} */ node, /** @type {number} */ id) => (chain.fixed ?? []).find((/** @type {any} */ f) => f.node === node && f.id === id)?.value;
  const mapped = (/** @type {string} */ node, /** @type {number} */ id) => (chain.controls ?? []).some((/** @type {any} */ c) => (c.map ?? []).some((/** @type {any} */ m) => m.to === node && m.id === id));
  /** @param {Record<string, any>} n @returns {DrawNode} */
  const node = (n) => {
    const id = names.get(n) ?? '';
    const kind = nodeKind(n);
    return settle({ id, kind, label: kind === 'effect' ? nameOf(n.effect) : BLOCK_WORDS[kind], children: (childrenOf(n) ?? []).map(node) },
      (s) => fixed(id, s), (s) => mapped(id, s));
  };
  return node(chain.tree);
}

/**
 * A chain in the form the pedal sends (GET_CHAIN), to draw. Each node's id is
 * its number.
 * @param {ChainRecord} record @param {Effect} effect Its description
 * @returns {DrawNode}
 */
export function drawingOfRecord(record, effect) {
  const names = nodeNames(record, effect);
  /** @type {Record<number, DrawNode['kind']>} */
  const kinds = { [ChainNodeKind.SERIES]: 'series', [ChainNodeKind.PARALLEL]: 'parallel', [ChainNodeKind.SPLIT]: 'split' };
  /** @type {any[]} */
  const nodes = record.nodes.map((n, i) => {
    const kind = kinds[n.kind] ?? 'effect';
    return { id: String(i), kind, label: kind === 'effect' ? names[i] : BLOCK_WORDS[kind], children: [] };
  });
  record.nodes.forEach((n, i) => { if (i && n.parent < i) nodes[n.parent].children.push(nodes[i]); });
  nodes.forEach((n, i) => settle(n, (s) => record.fixed.find((f) => f.node === i && f.id === s)?.value,
    (s) => record.mappings.some((m) => m.node === i && m.id === s)));
  return nodes[0];
}

/**
 * Fills in what a block's own settings mean for its drawing. One a control
 * sets is drawn as able to do either: the dry path there, the sides apart.
 * @param {Omit<DrawNode, 'dry' | 'mono'>} n
 * @param {(id: number) => number | undefined} fixed @param {(id: number) => boolean} mapped
 * @returns {DrawNode}
 */
function settle(n, fixed, mapped) {
  return Object.assign(n, {
    dry: n.kind === 'parallel' && (mapped(BlockSetting.DRY_LEVEL) || (fixed(BlockSetting.DRY_LEVEL) ?? 1) > 0),
    mono: n.kind === 'split' && !mapped(BlockSetting.MIX_TO_MONO) && (fixed(BlockSetting.MIX_TO_MONO) ?? 0) >= 0.5,
  });
}
