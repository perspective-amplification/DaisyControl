// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { labelLines, layOut, pathText } from './chain-drawing.js';
import { noteText } from './chain-notes.js';

/** @typedef {import('./chain-drawing.js').DrawNode} DrawNode */
/** @typedef {import('./chain-drawing.js').Shape} Shape */

/**
 * The marks a chain's drawing is made of, which the page and the saved file
 * share, and the drawing as an SVG file that needs nothing else to look
 * right. No DOM code.
 */

/**
 * @typedef {object} Mark An SVG element
 * @property {string} tag
 * @property {Record<string, string | number>} attributes
 * @property {string} [text]
 */

/** @param {string} tag @param {Record<string, string | number>} attributes @param {string} [text] @returns {Mark} */
const mark = (tag, attributes, text) => ({ tag, attributes, ...(text !== undefined && { text }) });

/** A knob badge's width. */
const KNOB_W = 24;

/** @param {import('./chain-drawing.js').Point[]} points */
export const pointsText = (points) => points.map((p) => p.join(',')).join(' ');

/** Text centred on a point. @param {number} x @param {number} y @param {string} text @param {string} [cls] */
const centred = (x, y, text, cls) => mark('text', { ...(cls && { class: cls }), x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, text);

/**
 * Badges for the knobs that work a block; "+2" for those there is no room for.
 * @param {import('./chain-notes.js').Note} note @param {number} x @param {number} y @param {number} most
 */
function knobMarks(note, x, y, most) {
  const all = note.knobs;
  const shown = all.length > most ? [...all.slice(0, most - 1), `+${all.length - (most - 1)}`] : all;
  return shown.flatMap((k, i) => {
    const at = x + i * (KNOB_W + 3);
    return [mark('rect', { class: 'knob', x: at, y, width: KNOB_W, height: 14, rx: 7 }), centred(at + KNOB_W / 2, y + 7.5, k, 'small')];
  });
}

/** What a shape is drawn with, from its own corner. @param {Shape} s @returns {Mark[]} */
export function shapeMarks(s) {
  /** @type {Mark[]} */
  const out = s.id === null ? [] : [mark('title', {}, s.label + noteText(s.note))];
  const mid = s.w / 2;
  if (s.type === 'port') {
    // Port.Input's outline: square behind, pointed in front.
    const tip = s.w - s.h / 2;
    out.push(mark('polygon', { points: `0,0 ${tip},0 ${s.w},${s.h / 2} ${tip},${s.h} 0,${s.h}` }), centred(tip / 2 + 2, s.h / 2, s.label));
    return out;
  }
  const effect = s.type === 'effect';
  out.push(mark('rect', { width: s.w, height: s.h }));
  if (effect) {
    const lines = labelLines(s.label);
    const value = s.note?.value;
    const middle = s.h / 2 - (value ? 7 : 0);
    lines.forEach((l, i) => out.push(centred(mid, middle + (i - (lines.length - 1) / 2) * 14, l)));
    if (value) out.push(centred(mid, s.h - 9, value.length > 17 ? `${value.slice(0, 16)}…` : value, 'small'));
    if (s.note?.cost) out.push(mark('text', { class: 'small', x: s.w, y: s.h + 11, 'text-anchor': 'end', 'dominant-baseline': 'central' }, s.note.cost));
  } else if (s.type === 'sum') {
    // The sigma of Block.SummingNode.
    const y = s.h / 2;
    out.push(mark('polyline', { points: pointsText([[7, -9], [-7, -9], [0, 0], [-7, 9], [7, 9]].map(([x, v]) => [mid + x, y + v])) }));
  } else (s.at ?? []).forEach((y, i) => out.push(centred(mid, y, i ? 'R' : 'L')));
  if (s.note?.knobs.length) out.push(...knobMarks(s.note, effect ? 0 : mid - KNOB_W / 2, s.h + 4, effect ? (s.note.cost ? 2 : 3) : 1));
  return out;
}

// ---------------------------------------------------------------- the file

/** The style standard's ink and its schematic canvas (`--pa-ink` and `.pa-canvas`), as a file cannot use the page's. */
export const INK = '#17141F';
export const CANVAS = '#FFFFFF';
const FONT = 'Inter, Segoe UI, Roboto, Helvetica, Arial, sans-serif';

/** The width a saved drawing wraps at, whatever the screen's, so that a chain always gives the same file. */
export const FILE_WIDTH = 1000;
const TITLE_H = 32;

/** Text for XML, without the control characters it does not allow. @param {string} s */
const escape = (s) => s.toWellFormed().replace(/[^\t\n\r\u0020-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
  .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

/** @param {string} tag @param {Record<string, string | number>} attributes @param {string} [inner] Already escaped */
function xml(tag, attributes, inner) {
  const open = `<${tag}${Object.entries(attributes).map(([k, v]) => ` ${k}="${escape(String(v))}"`).join('')}`;
  return inner === undefined ? `${open}/>` : `${open}>${inner}</${tag}>`;
}

/**
 * A mark with its style written on it. Text is centred by moving it down, as
 * not every program that opens an SVG knows dominant-baseline.
 * @param {Mark} m
 */
function styled({ tag, attributes, text }) {
  const { class: cls, 'dominant-baseline': baseline, ...rest } = attributes;
  const inner = text === undefined ? undefined : escape(text);
  if (tag === 'title') return xml(tag, {}, inner);
  if (tag === 'text') {
    const size = cls === 'small' ? 11 : 13;
    const y = Number(rest.y) + (baseline ? size * 0.35 : 0);
    return xml(tag, { ...rest, y: Number(y.toFixed(2)), 'font-size': size, fill: INK }, inner);
  }
  return xml(tag, { ...rest, fill: 'none', stroke: INK, 'stroke-width': cls === 'knob' ? 1 : 1.5 });
}

/**
 * A chain's drawing as an SVG file, headed with the chain's name, on white.
 * Stereo wires are a wide line with a white one along its middle: simpler
 * than the page's mask, which some programs do not draw.
 * @param {DrawNode} root @param {{ title: string, stereo: boolean, width?: number }} options
 */
export function chainSvg(root, { title, stereo, width = FILE_WIDTH }) {
  const d = layOut(root, width);
  const w = Math.max(d.width, title.length * 11 + 20);
  const h = d.height + TITLE_H;
  const line = (/** @type {import('./chain-drawing.js').Point[]} */ p, /** @type {string} */ stroke, /** @type {number} */ thick) => xml('polyline', { points: pointsText(p), fill: 'none', stroke, 'stroke-width': thick });
  const body = [
    ...(stereo ? [...d.wires.map((p) => line(p, INK, 5)), ...d.wires.map((p) => line(p, CANVAS, 2.4))] : d.wires.map((p) => line(p, INK, 1.5))),
    ...d.mono.map((p) => line(p, INK, 1.5)),
    ...d.dots.map(([cx, cy]) => xml('circle', { cx, cy, r: 3, fill: INK })),
    ...d.notes.map((n) => styled(mark('text', { x: n.x, y: n.y, 'text-anchor': 'middle' }, n.text))),
    ...d.shapes.map((s) => xml('g', { transform: `translate(${s.x} ${s.y})` }, shapeMarks(s).map(styled).join(''))),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>\n${xml('svg', { xmlns: 'http://www.w3.org/2000/svg', width: w, height: h, viewBox: `0 0 ${w} ${h}`, 'font-family': FONT }, `\n${[
    xml('title', {}, escape(title)),
    xml('desc', {}, escape(`Signal path: ${pathText(root)}`)),
    xml('rect', { width: w, height: h, fill: CANVAS }),
    xml('text', { x: 10, y: 24, 'font-size': 17, 'font-weight': 600, fill: INK }, escape(title)),
    xml('g', { transform: `translate(0 ${TITLE_H})` }, `\n${body.join('\n')}\n`),
  ].join('\n')}\n`)}\n`;
}

/** A file name for a chain's drawing. @param {string} name The chain's */
export function drawingFileName(name) {
  return `${name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'chain'}.svg`;
}
