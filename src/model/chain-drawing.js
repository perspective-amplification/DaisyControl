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
 * @property {boolean} [silent] For a split's empty side: whether its level is always 0
 * @property {import('./chain-notes.js').Note} [note] What to say about it, which makes an effect's block taller
 */

/**
 * @typedef {object} Shape
 * @property {'effect' | 'sum' | 'sides' | 'port'} type
 * @property {string | null} id The node it stands for; null for the ports
 * @property {number} x @property {number} y @property {number} w @property {number} h
 * @property {string} label Its full name
 * @property {number} [foot] Room under a block for its knobs and cost, or under an end bar for its knobs
 * @property {import('./chain-notes.js').Note} [note]
 * @property {number[]} [at] For 'sides', where L and R stand, down from y
 */

/** @typedef {[number, number]} Point */

/**
 * @typedef {object} Drawing
 * @property {number} width @property {number} height
 * @property {Shape[]} shapes
 * @property {Point[][]} wires Those that carry stereo, on the stereo build
 * @property {Point[][]} mono Those that carry one channel, inside a split
 * @property {Point[]} dots Where wires join
 * @property {{ x: number, y: number, text: string }[]} notes Words on a wire, centred
 * @property {Stretch[]} stretches Where something can go in series
 */

/**
 * @typedef {object} Stretch A wire something can be dropped on
 * @property {Point[]} points
 * @property {string | null} after The node just before it @property {string | null} before The node just after it
 * @property {string} [first] For a parallel block's dry lane, the block: a drop there is a branch
 */

/** A part of a drawing, with the heights its signal enters and leaves at. @typedef {Drawing & { in: number, out: number }} Part */

/** Sizes, in pixels. The block, ports and summing node take their forms from SchematicWeb's symbols. */
export const Size = Object.freeze({
  BLOCK_W: 96, BLOCK_H: 44, NOTED_H: 54, FOOT: 18, GAP: 24, LANE_GAP: 18, ROW_GAP: 28, TURN: 12, NODE_W: 28, NODE_PAD: 16, PORT_W: 44, PORT_H: 24, DRY_W: 48, DRY_H: 28, MARGIN: 10,
});

/** @param {Partial<Part>} p @returns {Part} */
const part = (p) => ({ width: 0, height: 0, in: 0, out: 0, shapes: [], wires: [], mono: [], dots: [], notes: [], stretches: [], ...p });

/** Adds a part to another, moved into place. @param {Part} to @param {Part} p @param {number} dx @param {number} dy */
function put(to, p, dx, dy) {
  to.shapes.push(...p.shapes.map((s) => ({ ...s, x: s.x + dx, y: s.y + dy })));
  for (const kind of /** @type {const} */ (['wires', 'mono'])) {
    to[kind].push(...p[kind].map((w) => w.map((/** @type {Point} */ [x, y]) => /** @type {Point} */ ([x + dx, y + dy]))));
  }
  to.dots.push(...p.dots.map((/** @type {Point} */ [x, y]) => /** @type {Point} */ ([x + dx, y + dy])));
  to.notes.push(...p.notes.map((n) => ({ ...n, x: n.x + dx, y: n.y + dy })));
  to.stretches.push(...p.stretches.map((s) => ({ ...s, points: s.points.map((/** @type {Point} */ [x, y]) => /** @type {Point} */ ([x + dx, y + dy])) })));
}

/** The node a signal meets first in another, or last. @param {DrawNode} node @param {boolean} last @returns {string} */
function endOf(node, last) {
  const n = node.kind === 'series' ? node.children[last ? node.children.length - 1 : 0] : null;
  return n ? endOf(n, last) : node.id;
}

/** Adds a wire that something can be dropped on. @param {Part} to @param {Point[]} points @param {DrawNode | null} after @param {DrawNode | null} before */
function wireBetween(to, points, after, before) {
  to.wires.push(points);
  to.stretches.push({ points, after: after && endOf(after, true), before: before && endOf(before, false) });
}

/** A plain wire with a word above it, for a path with no effects. @param {Pick<Stretch, 'before' | 'first'>} drop @param {boolean} [silent] */
const dryWire = (drop, silent = false) => part({
  stretches: [{ points: [[0, Size.DRY_H - 8], [Size.DRY_W, Size.DRY_H - 8]], after: null, ...drop }],
  width: Size.DRY_W, height: Size.DRY_H, in: Size.DRY_H - 8, out: Size.DRY_H - 8,
  wires: [[[0, Size.DRY_H - 8], [Size.DRY_W, Size.DRY_H - 8]]],
  notes: [{ x: Size.DRY_W / 2, y: Size.DRY_H - 14, text: silent ? 'silent' : 'dry' }],
});

/** @param {DrawNode} node @param {number} max The width to keep within, where wrapping can @returns {Part} */
function layNode(node, max) {
  if (node.kind === 'effect') {
    const h = node.note ? Size.NOTED_H : Size.BLOCK_H;
    const foot = node.note ? Size.FOOT : 0;
    return part({
      width: Size.BLOCK_W, height: h + foot, in: h / 2, out: h / 2,
      shapes: [{ type: 'effect', id: node.id, x: 0, y: 0, w: Size.BLOCK_W, h, label: node.label, ...(node.note && { foot, note: node.note }) }],
    });
  }
  if (node.kind === 'series') return laySeries(node, max);
  return layLanes(node, max);
}

/** Parts side by side, joined by wires, each level with the one before. @param {Part[]} parts @param {(DrawNode | null)[]} nodes What each is, null for a port @returns {Part} */
function layRow(parts, nodes) {
  let line = 0;
  const tops = parts.map((p) => { const top = line - p.in; line = top + p.out; return top; });
  const above = Math.min(...tops);
  const row = part({ in: -above, height: Math.max(...parts.map((p, i) => tops[i] + p.height)) - above });
  parts.forEach((p, i) => {
    if (i) {
      wireBetween(row, [[row.width, row.out], [row.width + Size.GAP, row.out]], nodes[i - 1], nodes[i]);
      row.width += Size.GAP;
    }
    put(row, p, row.width, tops[i] - above);
    row.width += p.width;
    row.out = tops[i] - above + p.out;
  });
  return row;
}

/** @param {DrawNode} node @param {number} max @returns {Part} */
function laySeries(node, max) {
  const { children } = node;
  if (!children.length) return dryWire({ before: node.id }, node.silent);
  const all = layRow(children.map((c) => layNode(c, max)), children);
  if (all.width <= max || children.length === 1) return all;

  const parts = children.map((c) => layNode(c, max - 2 * Size.TURN));
  // A block too wide to wrap gives every row its width.
  const room = Math.max(max - 2 * Size.TURN, ...parts.map((p) => p.width));
  /** @type {Part[][]} */
  const rows = [];
  let used = 0;
  for (const p of parts) {
    if (rows.length && used + Size.GAP + p.width <= room) {
      rows[rows.length - 1].push(p);
      used += Size.GAP + p.width;
    } else {
      rows.push([p]);
      used = p.width;
    }
  }
  // How many of the children stand on the rows before each.
  const starts = rows.map((_, i) => rows.slice(0, i).reduce((n, r) => n + r.length, 0));
  const laid = rows.map((r, i) => layRow(r, children.slice(starts[i], starts[i] + r.length)));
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
    wireBetween(out, [...wire, [Size.TURN, y + r.in]], children[starts[i] - 1] ?? null, children[starts[i]]);
    put(out, r, Size.TURN, y);
    wire = [[Size.TURN + r.width, y + r.out], [right, y + r.out]];
    if (i === 0) out.in = r.in;
    out.out = y + r.out;
    y += r.height;
  });
  wireBetween(out, wire, children[children.length - 1], null);
  out.height = y;
  return out;
}

/** A parallel block or a split. @param {DrawNode} node @param {number} max @returns {Part} */
function layLanes(node, max) {
  const split = node.kind === 'split';
  const head = split ? Size.NODE_W + Size.TURN : Size.TURN;
  const tail = Size.TURN + Size.NODE_W;
  const lanes = node.children.map((c) => layNode(c, max - head - tail));
  /** @type {(DrawNode | null)[]} */
  const nodes = [...node.children];
  if (!split && node.dry) {
    lanes.unshift(dryWire({ before: null, first: node.id }));
    nodes.unshift(null);
  }
  if (!lanes.length) return dryWire({ before: node.id });

  const out = part({ width: head + Math.max(...lanes.map((l) => l.width)) + tail });
  const end = out.width - Size.NODE_W;
  /** @type {number[]} */
  const ins = [];
  /** @type {number[]} */
  const outs = [];
  // Room for the end nodes to stand past the outer lanes' wires.
  let y = Math.max(0, Size.NODE_PAD - Math.min(lanes[0].in, lanes[0].out));
  lanes.forEach((l, i) => {
    const n = nodes[i];
    put(out, l, head, y);
    ins.push(y + l.in);
    outs.push(y + l.out);
    /** @type {Point[]} */
    const tail = [[head + l.width, y + l.out], [end, y + l.out]];
    out.wires.push(tail);
    // A side with nothing on it has its own stretch; a dry lane too.
    if (n && !(n.kind === 'series' && !n.children.length)) {
      out.stretches.push({ points: tail, after: endOf(n, true), before: null }, { points: [[split ? Size.NODE_W : 0, y + l.in], [head, y + l.in]], after: null, before: endOf(n, false) });
    }
    y += l.height + Size.LANE_GAP;
  });
  // The middle lane, or midway between the two in the middle.
  const middle = (/** @type {number[]} */ ys) => (ys[Math.floor((ys.length - 1) / 2)] + ys[Math.ceil((ys.length - 1) / 2)]) / 2;
  const node_ = (/** @type {number[]} */ ys) => ({ y: ys[0] - Size.NODE_PAD, w: Size.NODE_W, h: ys[ys.length - 1] - ys[0] + 2 * Size.NODE_PAD, id: node.id, label: node.label });
  // An end bar that shows its knobs keeps the room under it, as an effect's block does.
  const foot = node.note?.knobs.length ? Size.FOOT : 0;
  const noted = node.note && { foot, note: node.note };
  out.in = middle(ins);
  out.out = middle(outs);
  out.height = Math.max(y - Size.LANE_GAP, ins[ins.length - 1] + Size.NODE_PAD + (split ? foot : 0), outs[outs.length - 1] + Size.NODE_PAD + foot);
  if (split) {
    out.shapes.push({ type: 'sides', x: 0, at: ins.map((v) => v - ins[0] + Size.NODE_PAD), ...node_(ins), ...noted });
    for (const v of ins) out.wires.push([[Size.NODE_W, v], [head, v]]);
  } else if (ins.length > 1) {
    out.wires.push([[head, ins[0]], [0, ins[0]], [0, ins[ins.length - 1]], [head, ins[ins.length - 1]]]);
    for (const v of ins.slice(1, -1)) out.wires.push([[0, v], [head, v]]);
    out.dots.push([0, out.in], ...ins.slice(1, -1).filter((v) => v !== out.in).map((v) => /** @type {Point} */ ([0, v])));
  } else out.wires.push([[0, ins[0]], [head, ins[0]]]);
  if (split && !node.mono) out.shapes.push({ type: 'sides', x: end, at: outs.map((v) => v - outs[0] + Size.NODE_PAD), ...node_(outs) });
  else out.shapes.push({ type: 'sum', x: end, ...node_(outs), ...noted });
  if (split) {
    out.mono.push(...out.wires);
    out.wires = [];
  }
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
  const row = layRow([port('In'), layNode(root, room), port('Out')], [null, root, null]);
  const out = part({ width: row.width + 2 * Size.MARGIN, height: row.height + 2 * Size.MARGIN });
  put(out, row, Size.MARGIN, Size.MARGIN);
  const { width, height, shapes, wires, mono, dots, notes, stretches } = out;
  return { width, height, shapes, wires, mono, dots, notes, stretches };
}

/** How near a wire or block a drop counts as on it, in pixels. */
const REACH = 22;
/** How much of a block's end is for a drop before or after it. */
const END_W = 22;
/** How far above or below a block still means beside it: half the gap between lanes. */
const BESIDE = Size.LANE_GAP / 2;

/** @param {number} v @param {number} a @param {number} b */
const clamp = (v, a, b) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), v));

/**
 * @typedef {import('./chain-drop.js').DropTarget & { mark: { x: number, y: number, w: number, h: number } }} Place
 *   A drop's target, and where to mark it
 */

/** The mark across a wire, in the middle of its longest level stretch. @param {Stretch} s */
function markOn(s) {
  let best = { x: s.points[0][0], y: s.points[0][1], length: -1 };
  s.points.forEach(([x, y], i) => {
    const [px, py] = s.points[i - 1] ?? [x, y];
    if (i && py === y && Math.abs(x - px) > best.length) best = { x: (x + px) / 2, y, length: Math.abs(x - px) };
  });
  return { x: best.x - 2.5, y: best.y - 18, w: 5, h: 36 };
}

/** @param {Stretch} s @returns {Place} */
function placeOn(s) {
  const mark = markOn(s);
  if (s.first) return { where: 'first', id: s.first, mark };
  return s.before !== null ? { where: 'before', id: s.before, mark } : { where: 'after', id: s.after ?? 'root', mark };
}

/**
 * Where something dropped at a point goes: on a wire or a block's end, in
 * series there; above or below a block's middle, in parallel with it. The
 * end bars of a parallel block or split stand for the whole of it.
 * @param {Drawing} d @param {number} x @param {number} y
 * @returns {Place | null} Null if nothing is near
 */
export function placeAt(d, x, y) {
  for (const s of d.shapes) {
    if (s.id === null || x < s.x || x > s.x + s.w || y < s.y - BESIDE || y > s.y + s.h + (s.foot ?? 0) + BESIDE) continue;
    const effect = s.type === 'effect';
    const left = d.shapes.find((o) => o.id === s.id) === s && s.type === 'sides';
    /** @type {'before' | 'after' | null} */
    let end = null;
    if (effect) end = x < s.x + END_W ? 'before' : x > s.x + s.w - END_W ? 'after' : null;
    else if (y > s.y + Size.NODE_PAD && y < s.y + s.h - Size.NODE_PAD) end = left ? 'before' : 'after';
    if (end) {
      const wire = d.stretches.find((t) => t[/** @type {'before' | 'after'} */ (end)] === s.id);
      return wire ? placeOn(wire) : null;
    }
    const above = y < s.y + s.h / 2;
    return { where: above ? 'above' : 'below', id: s.id, mark: { x: s.x, y: above ? s.y - 7 : s.y + s.h + (s.foot ?? 0) + 2, w: s.w, h: 5 } };
  }
  let near = REACH;
  let found = null;
  for (const s of d.stretches) {
    s.points.forEach(([bx, by], i) => {
      const [ax, ay] = s.points[i - 1] ?? [bx, by];
      const far = Math.hypot(x - clamp(x, ax, bx), y - clamp(y, ay, by));
      if (far < near) { near = far; found = s; }
    });
  }
  return found ? placeOn(found) : null;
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
    case 'series': return node.children.length ? node.children.map(inner).join(', then ') : node.silent ? 'silent' : 'dry';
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
  const names = new Map(walk(chain).map((e) => {
    if (e.name === undefined) throw new RangeError('a node to draw has no name');
    return [e.node, e.name];
  }));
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
 * sets is drawn as able to do either: the dry path there, the sides apart, an
 * empty side dry.
 * @param {Omit<DrawNode, 'dry' | 'mono'>} n
 * @param {(id: number) => number | undefined} fixed @param {(id: number) => boolean} mapped
 * @returns {DrawNode}
 */
function settle(n, fixed, mapped) {
  if (n.kind === 'split') {
    n.children.forEach((c, i) => {
      const level = BlockSetting.BRANCH_GAIN + i;
      if (c.kind === 'series' && !c.children.length) c.silent = !mapped(level) && fixed(level) === 0;
    });
  }
  return Object.assign(n, {
    dry: n.kind === 'parallel' && (mapped(BlockSetting.DRY_LEVEL) || (fixed(BlockSetting.DRY_LEVEL) ?? 1) > 0),
    mono: n.kind === 'split' && !mapped(BlockSetting.MIX_TO_MONO) && (fixed(BlockSetting.MIX_TO_MONO) ?? 0) >= 0.5,
  });
}
