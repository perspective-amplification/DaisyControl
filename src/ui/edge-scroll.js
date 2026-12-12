// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Scrolls the page while a drag is held near its top or bottom edge, so a
 * drag can reach a place off screen. With a finger busy dragging, a touch
 * screen has no other way to scroll (phase 9c); a mouse wheel works too.
 */

/** How close to an edge scrolling starts, in CSS pixels. */
export const EDGE_ZONE = 56;
/** The most the page scrolls in one step, in CSS pixels. */
export const EDGE_MAX_STEP = 18;

/**
 * How far to scroll in one step for a pointer at y in a viewport of the
 * given height: negative near the top, positive near the bottom, faster the
 * nearer the edge, 0 elsewhere.
 * @param {number} y @param {number} height
 */
export function edgeStep(y, height, zone = EDGE_ZONE, max = EDGE_MAX_STEP) {
  if (!(height > 2 * zone)) return 0;
  const into = y < zone ? y - zone : y > height - zone ? y - (height - zone) : 0;
  return Math.round(Math.max(-1, Math.min(1, into / zone)) * max);
}

export class EdgeScroll {
  /**
   * @param {(x: number, y: number) => void} onScroll Called after each step
   *   with the pointer's last place, so the drop target can be found again.
   * @param {Window} [win]
   */
  constructor(onScroll, win = window) {
    this.onScroll = onScroll;
    this.win = win;
    /** @type {ReturnType<typeof setInterval> | null} */
    this.timer = null;
    this.x = 0;
    this.y = 0;
  }

  /** The pointer moved during a drag. @param {number} x @param {number} y */
  move(x, y) {
    this.x = x;
    this.y = y;
    if (edgeStep(y, this.win.innerHeight) === 0) { this.stop(); return; }
    if (this.timer === null) this.timer = setInterval(() => this.step(), 16);
  }

  step() {
    const dy = edgeStep(this.y, this.win.innerHeight);
    const before = this.win.scrollY;
    if (dy) this.win.scrollBy(0, dy);
    if (!dy || this.win.scrollY === before) { this.stop(); return; }
    this.onScroll(this.x, this.y);
  }

  /** The drag ended or left the edge. */
  stop() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
}
