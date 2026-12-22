// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { layOut, pathText, placeAt } from '../model/chain-drawing.js';
import { noteText } from '../model/chain-notes.js';
import { chainSvg, drawingFileName, pointsText, shapeMarks } from '../model/chain-svg.js';
import { firstOrLast, stopText } from '../model/chain-keys.js';
import { make, saveBlob } from './dom.js';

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
  if (s.id !== null) /** @type {SVGElement} */ (g).dataset.node = s.id;
  g.append(...shapeMarks(s).map((m) => svg(m.tag, m.attributes, m.text)));
  return g;
}

/** For masks' ids, which are the page's. */
let masks = 0;

/**
 * Stereo wires as double lines: a wide stroke with its middle masked out, so
 * that the lines join cleanly at corners and branches.
 * @param {import('../model/chain-drawing.js').Drawing} d
 */
function doubleWires(d) {
  const id = `stereo-wires-${++masks}`;
  const mask = svg('mask', { id, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: d.width, height: d.height });
  const lines = (/** @type {string} */ cls) => d.wires.map((w) => svg('polyline', { class: cls, points: pointsText(w) }));
  mask.append(...lines('mask-show'), ...lines('mask-hide'));
  const fill = svg('rect', { class: 'stereo-wires', width: d.width, height: d.height, mask: `url(#${id})` });
  return [mask, fill];
}

/**
 * A chain's schematic on a white canvas, drawn again to fit when its width
 * changes. The drawing is one image to a screen reader, its description the
 * signal path in words; the list it stands beside holds the detail. One
 * whose nodes can be selected is a list box instead, each node an option
 * and the selected one the tab stop; its owner handles the keys.
 */
export class ChainDrawingView {
  /**
   * @param {(id: string) => void} [onSelect] Called with a node's id when it is clicked
   * @param {(e: PointerEvent, id: string, source: Element) => void} [onPress] Called when a node is pressed, which may begin a drag
   */
  constructor(onSelect, onPress) {
    this.root = make('div', undefined, `pa-canvas chain-drawing${onSelect ? ' selectable' : ''}`);
    /** @type {DrawNode | null} */
    this.node = null;
    this.stereo = true;
    this.selectable = !!onSelect;
    /** @type {import('../model/chain-drawing.js').Drawing | null} */
    this.drawn = null;
    /** @type {SVGElement | null} */
    this.marker = null;
    /** @type {string | null} */
    this.selected = null;
    this.width = 0;
    if (onSelect) {
      this.root.addEventListener('click', (e) => {
        const hit = /** @type {SVGElement | null} */ (/** @type {Element} */ (e.target).closest('[data-node]'));
        if (hit?.dataset.node) onSelect(hit.dataset.node);
      });
    }
    if (onPress) {
      this.root.addEventListener('pointerdown', (e) => {
        const hit = /** @type {SVGElement | null} */ (/** @type {Element} */ (e.target).closest('[data-node]'));
        if (hit?.dataset.node) onPress(e, hit.dataset.node, hit);
      });
    }
    this.watch = new ResizeObserver(() => { if (this.root.clientWidth !== this.width) this.draw(); });
    this.watch.observe(this.root);
  }

  /**
   * @param {DrawNode} node
   * @param {string | null} [selected] The id of the node to mark
   * @param {boolean} [stereo] Whether the pedal's path is stereo, as it is but for the amp build
   */
  show(node, selected = null, stereo = true) {
    this.stereo = stereo;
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
    const image = svg('svg', { width: d.width, height: d.height, viewBox: `0 0 ${d.width} ${d.height}`, role: this.selectable ? 'listbox' : 'img', 'aria-label': `Signal path: ${pathText(this.node)}` });
    if (this.stereo && d.wires.length) image.append(...doubleWires(d));
    for (const w of this.stereo ? d.mono : [...d.wires, ...d.mono]) image.append(svg('polyline', { class: 'wire', points: pointsText(w) }));
    for (const [cx, cy] of d.dots) image.append(svg('circle', { class: 'dot', cx, cy, r: 3 }));
    for (const n of d.notes) image.append(svg('text', { class: 'note', x: n.x, y: n.y, 'text-anchor': 'middle' }, n.text));
    const shapes = d.shapes.map((s) => drawShape(s, s.id !== null && s.id === this.selected));
    image.append(...shapes);
    if (this.selectable) this.addOptions(image, d, shapes);
    this.drawn = d;
    this.marker = svg('rect', { class: 'drop-mark', rx: 2, visibility: 'hidden' });
    image.append(this.marker);
    const { scrollLeft } = this.root;
    const focused = this.root.contains(document.activeElement);
    this.root.replaceChildren(image);
    if (focused) this.focus();
    this.root.scrollLeft = scrollLeft;
  }

  /** Saves the drawing as an SVG file, laid out for a page and not this screen. @param {string} name The chain's @returns {string | null} The file's name */
  save(name) {
    if (!this.node) return null;
    const file = drawingFileName(name);
    saveBlob(new Blob([chainSvg(this.node, { title: name, stereo: this.stereo })], { type: 'image/svg+xml' }), file);
    return file;
  }

  /** Makes each node an option, once. @param {SVGElement} image @param {import('../model/chain-drawing.js').Drawing} d @param {SVGElement[]} shapes */
  addOptions(image, d, shapes) {
    const root = /** @type {DrawNode} */ (this.node);
    // A series block is not drawn: what is in it stands for it.
    const stop = d.shapes.some((s) => s.id === this.selected) ? this.selected : firstOrLast(root, false);
    for (const e of image.children) if (!e.matches('.node')) e.setAttribute('aria-hidden', 'true');
    d.shapes.forEach((s, i) => {
      if (s.id === null) return;
      if (d.shapes.findIndex((o) => o.id === s.id) !== i) { shapes[i].setAttribute('aria-hidden', 'true'); return; }
      const text = stopText(root, s.id) + noteText(s.note);
      for (const [k, v] of Object.entries({ role: 'option', 'aria-selected': s.id === this.selected, 'aria-label': text, tabindex: s.id === stop ? 0 : -1 })) shapes[i].setAttribute(k, String(v));
    });
  }

  /** Puts the focus on the selected node, or the first. */
  focus() {
    /** @type {SVGElement | null} */ (this.root.querySelector('[tabindex="0"]'))?.focus();
  }

  /** Whether a point of the window is on the canvas. @param {number} x @param {number} y */
  contains(x, y) {
    const r = this.root.getBoundingClientRect();
    return r.width > 0 && x >= r.left && x <= r.right && y >= r.top - 8 && y <= r.bottom + 8;
  }

  /** Where something dropped at a point of the window goes, or null. @param {number} x @param {number} y */
  placeAt(x, y) {
    const r = this.root.firstElementChild?.getBoundingClientRect();
    return this.drawn && r ? placeAt(this.drawn, x - r.left, y - r.top) : null;
  }

  /** The node drawn at a point of the window, or null. @param {number} x @param {number} y */
  nodeAt(x, y) {
    const el = document.elementFromPoint(x, y);
    const hit = el && this.root.contains(el) ? /** @type {SVGElement | null} */ (el.closest('[data-node]')) : null;
    return hit?.dataset.node ?? null;
  }

  /** Marks a node a knob would go to. @param {string | null} id Null for none */
  aim(id) {
    for (const g of this.root.querySelectorAll('.node')) g.classList.toggle('aimed', id !== null && /** @type {SVGElement} */ (g).dataset.node === id);
  }

  /** Marks a drop's place, or clears the mark. @param {import('../model/chain-drawing.js').Place | null} place */
  mark(place) {
    if (!this.marker) return;
    if (place) for (const [k, v] of Object.entries({ x: place.mark.x, y: place.mark.y, width: place.mark.w, height: place.mark.h })) this.marker.setAttribute(k, String(v));
    this.marker.setAttribute('visibility', place ? 'visible' : 'hidden');
  }

  /** Fades a node while it is dragged. @param {string | null} id Null for none */
  fade(id) {
    for (const g of this.root.querySelectorAll('.node')) g.classList.toggle('moving', id !== null && /** @type {SVGElement} */ (g).dataset.node === id);
  }

  /** Scrolls the canvas sideways while a drag is near one of its sides. @param {number} x */
  scrollNear(x) {
    const r = this.root.getBoundingClientRect();
    if (x < r.left + 28) this.root.scrollLeft -= 10;
    else if (x > r.right - 28) this.root.scrollLeft += 10;
  }
}
