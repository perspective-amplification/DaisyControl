// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { labelLines, layOut, pathText } from '../model/chain-drawing.js';
import { make } from './dom.js';

/** @typedef {import('../model/chain-drawing.js').DrawNode} DrawNode */
/** @typedef {import('../model/chain-drawing.js').Shape} Shape */

const SVG = 'http://www.w3.org/2000/svg';

/** @param {string} tag @param {Record<string, string | number>} attributes @param {string} [text] */
function svg(tag, attributes, text) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}

/** @param {Shape} s @param {boolean} selected */
function drawShape(s, selected) {
  const g = svg('g', { class: `shape${selected ? ' selected' : ''}${s.id === null ? '' : ' node'}`, transform: `translate(${s.x} ${s.y})` });
  if (s.id !== null) {
    /** @type {SVGElement} */ (g).dataset.node = s.id;
    g.append(svg('title', {}, s.label));
  }
  const mid = s.w / 2;
  const text = (/** @type {number} */ y, /** @type {string} */ t) => svg('text', { x: mid, y, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, t);
  if (s.type === 'port') {
    // Port.Input's outline: square behind, pointed in front.
    const tip = s.w - s.h / 2;
    g.append(svg('polygon', { points: `0,0 ${tip},0 ${s.w},${s.h / 2} ${tip},${s.h} 0,${s.h}` }), svg('text', { x: tip / 2 + 2, y: s.h / 2, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, s.label));
    return g;
  }
  g.append(svg('rect', { width: s.w, height: s.h }));
  if (s.type === 'effect') {
    const lines = labelLines(s.label);
    lines.forEach((l, i) => g.append(text(s.h / 2 + (i - (lines.length - 1) / 2) * 15, l)));
  } else if (s.type === 'sum') {
    // The sigma of Block.SummingNode.
    const y = s.h / 2;
    g.append(svg('polyline', { points: [[7, -9], [-7, -9], [0, 0], [-7, 9], [7, 9]].map(([x, v]) => `${mid + x},${y + v}`).join(' ') }));
  } else (s.at ?? []).forEach((y, i) => g.append(text(y, i ? 'R' : 'L')));
  return g;
}

/**
 * A chain's schematic on a white canvas, drawn again to fit when its width
 * changes. The drawing is one image to a screen reader, its description the
 * signal path in words; the list it stands beside holds the detail.
 */
export class ChainDrawingView {
  /** @param {(id: string) => void} [onSelect] Called with a node's id when it is clicked */
  constructor(onSelect) {
    this.root = make('div', undefined, `pa-canvas chain-drawing${onSelect ? ' selectable' : ''}`);
    /** @type {DrawNode | null} */
    this.node = null;
    /** @type {string | null} */
    this.selected = null;
    this.width = 0;
    if (onSelect) {
      this.root.addEventListener('click', (e) => {
        const hit = /** @type {SVGElement | null} */ (/** @type {Element} */ (e.target).closest('[data-node]'));
        if (hit?.dataset.node) onSelect(hit.dataset.node);
      });
    }
    this.watch = new ResizeObserver(() => { if (this.root.clientWidth !== this.width) this.draw(); });
    this.watch.observe(this.root);
  }

  /** @param {DrawNode} node @param {string | null} [selected] The id of the node to mark */
  show(node, selected = null) {
    this.node = node;
    this.selected = selected;
    this.draw();
  }

  draw() {
    this.width = this.root.clientWidth;
    // Out of sight (a closed section, another tab) it has no width: it is
    // drawn when it gets one.
    if (!this.node || !this.width) return;
    const d = layOut(this.node, this.width);
    const image = svg('svg', { width: d.width, height: d.height, viewBox: `0 0 ${d.width} ${d.height}`, role: 'img', 'aria-label': `Signal path: ${pathText(this.node)}` });
    for (const w of d.wires) image.append(svg('polyline', { class: 'wire', points: w.map((p) => p.join(',')).join(' ') }));
    for (const [cx, cy] of d.dots) image.append(svg('circle', { class: 'dot', cx, cy, r: 3 }));
    for (const n of d.notes) image.append(svg('text', { class: 'note', x: n.x, y: n.y, 'text-anchor': 'middle' }, n.text));
    for (const s of d.shapes) image.append(drawShape(s, s.id !== null && s.id === this.selected));
    const { scrollLeft } = this.root;
    this.root.replaceChildren(image);
    this.root.scrollLeft = scrollLeft;
  }
}
