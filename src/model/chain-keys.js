// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { SIDE_NAMES } from './chain-model.js';

/** @typedef {import('./chain-drawing.js').DrawNode} DrawNode */
/** @typedef {import('./chain-drop.js').DropTarget} DropTarget */
/** @typedef {'left' | 'right' | 'up' | 'down'} Direction */

/**
 * Getting about a chain's drawing with the arrow keys, and moving a node with
 * them: left and right follow the signal, up and down go between lanes. The
 * end bars of a parallel block or a split are the block itself: a parallel
 * block's comes after its branches, a split's before its sides. A series
 * block has nothing to stop at, only what is in it. No DOM code.
 */

/** A node and where it stands: the block it is in and its place there. @typedef {{ node: DrawNode, parent: DrawNode | null, index: number }} Step */

/** The way to a node from the root, the node last; empty if it is not there. @param {DrawNode} root @param {string} id @returns {Step[]} */
function trail(root, id) {
  /** @param {Step} step @returns {Step[]} */
  const look = (step) => {
    if (step.node.id === id) return [step];
    for (const [index, node] of step.node.children.entries()) {
      const rest = look({ node, parent: step.node, index });
      if (rest.length) return [step, ...rest];
    }
    return [];
  };
  return look({ node: root, parent: null, index: 0 });
}

/** Whether a block's children are lanes. @param {DrawNode | null} n */
const hasLanes = (n) => n?.kind === 'parallel' || n?.kind === 'split';

/** The first stop in a node, or its last; null for a dry side. @param {DrawNode} n @param {boolean} last @returns {string | null} */
function endStop(n, last) {
  if (n.kind === 'effect' || n.kind === (last ? 'parallel' : 'split')) return n.id;
  const children = n.kind === 'series' && last ? [...n.children].reverse() : n.children;
  for (const c of children) {
    const stop = endStop(c, last);
    if (stop !== null) return stop;
  }
  return n.kind === 'series' ? null : n.id;
}

/** The first or last stop in the drawing, or null if it has none. @param {DrawNode} root @param {boolean} last */
export const firstOrLast = (root, last) => endStop(root, last);

/**
 * The node an arrow key goes to from another, or null to stay.
 * @param {DrawNode} root @param {string} id @param {Direction} direction
 * @returns {string | null}
 */
export function neighbour(root, id, direction) {
  const way = trail(root, id);
  if (!way.length) return endStop(root, false);
  const { node } = way[way.length - 1];
  if (direction === 'left' || direction === 'right') {
    const on = direction === 'right';
    // Into a block, from its own bar.
    if (node.kind === (on ? 'split' : 'parallel')) {
      for (const c of node.children) {
        const stop = endStop(c, !on);
        if (stop !== null) return stop;
      }
    }
    for (let i = way.length - 1; i > 0; i--) {
      const { parent, index } = way[i];
      if (parent?.kind === 'series') {
        for (let k = index + (on ? 1 : -1); k >= 0 && k < parent.children.length; k += on ? 1 : -1) {
          const stop = endStop(parent.children[k], !on);
          if (stop !== null) return stop;
        }
      } else if (parent?.kind === (on ? 'parallel' : 'split')) return parent.id;
    }
    return null;
  }
  const by = direction === 'down' ? 1 : -1;
  for (let i = way.length - 1; i > 0; i--) {
    const { parent, index } = way[i];
    if (!parent || !hasLanes(parent)) continue;
    // As far along the next lane as this one.
    const along = way[i].node.kind === 'series' ? way[i + 1]?.index ?? 0 : 0;
    for (let k = index + by; k >= 0 && k < parent.children.length; k += by) {
      const lane = parent.children[k];
      const stop = endStop(lane.kind === 'series' && lane.children.length ? lane.children[Math.min(along, lane.children.length - 1)] : lane, false);
      if (stop !== null) return stop;
    }
  }
  return null;
}

/**
 * Where Alt and an arrow key put a node. Left and right: one place along its
 * series, or out of its block at the end of a lane. Up and down: onto the end
 * of the next lane, or a lane of its own past the last; where there are no
 * lanes, beside what comes before it (or after, if it is first), or onto a
 * side of it if that is a split.
 * @param {DrawNode} root @param {string} id @param {Direction} direction
 * @returns {DropTarget | null} Null if there is nowhere to go that way
 */
export function moveTarget(root, id, direction) {
  const way = trail(root, id);
  if (way.length < 2) return null;
  if (direction === 'left' || direction === 'right') {
    const by = direction === 'right' ? 1 : -1;
    const where = by > 0 ? 'after' : 'before';
    for (let i = way.length - 1; i > 0; i--) {
      const parent = /** @type {DrawNode} */ (way[i].parent);
      if (hasLanes(parent)) return { where, id: parent.id };
      const next = parent.children[way[i].index + by];
      if (next) return { where, id: next.id };
    }
    return null;
  }
  const by = direction === 'down' ? 1 : -1;
  const where = by > 0 ? 'below' : 'above';
  for (let i = way.length - 1; i > 0; i--) {
    const parent = /** @type {DrawNode} */ (way[i].parent);
    if (!hasLanes(parent)) continue;
    const lane = parent.children[way[i].index + by];
    if (lane) return { where: 'after', id: lane.id };
    // Past the last lane: a branch of its own, unless it is one already.
    if (parent.kind === 'parallel' && i < way.length - 1) return { where, id: parent.id };
    return null;
  }
  const { parent, index } = way[way.length - 1];
  const beside = parent?.children[index - 1] ?? parent?.children[index + 1];
  if (!beside) return null;
  if (beside.kind === 'split') return { where: 'after', id: beside.children[by > 0 ? 1 : 0].id };
  return { where, id: beside.id };
}

/**
 * A node in words, for a screen reader: what it is, its name, and the lane it
 * is in.
 * @param {DrawNode} root @param {string} id
 */
export function stopText(root, id) {
  const way = trail(root, id);
  if (!way.length) return '';
  const { node } = way[way.length - 1];
  const lane = [...way].reverse().find((s) => hasLanes(s.parent));
  const where = !lane?.parent ? '' : lane.parent.kind === 'split' ? `, ${SIDE_NAMES[lane.index]?.toLowerCase()} side`
    : `, branch ${lane.index + 1} of ${lane.parent.children.length}`;
  return `${node.label}${id === 'root' || id === node.label ? '' : `, ${id}`}${where}`;
}
