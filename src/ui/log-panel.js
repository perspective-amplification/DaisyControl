// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/** @typedef {import('../model/connection.js').LogEntry} LogEntry */

const LEVEL_NAMES = ['Error', 'Warning', 'Info', 'Debug'];

/** @param {number} level */
export function levelName(level) {
  return LEVEL_NAMES[level] ?? `Level ${level}`;
}

/**
 * Pedal time (milliseconds since it started) as m:ss.mmm or h:mm:ss.mmm.
 * @param {number} ms
 */
export function formatPedalTime(ms) {
  const millis = ms % 1000;
  const totalSeconds = Math.floor(ms / 1000);
  const s = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const m = totalMinutes % 60;
  const h = Math.floor(totalMinutes / 60);
  const tail = `${String(s).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${tail}` : `${m}:${tail}`;
}

/** @param {number} n */
export function droppedText(n) {
  return n === 1 ? '1 message was lost here.' : `${n} messages were lost here.`;
}

/**
 * The log panel: pedal log messages and the app's own notes, newest last.
 * Text from the pedal is untrusted and only ever set with textContent.
 */
export class LogPanel {
  /**
   * @param {HTMLElement} list An <ol> to fill
   * @param {{ maxEntries?: number }} [options]
   */
  constructor(list, options = {}) {
    this.list = list;
    this.maxEntries = options.maxEntries ?? 1000;
  }

  /** @param {LogEntry} entry */
  add(entry) {
    const scroller = this.list.parentElement ?? this.list;
    const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 8;

    if (entry.dropped > 0) this.append(this.line('dropped', null, droppedText(entry.dropped), null));
    this.append(this.line(`level-${entry.level} source-${entry.source}`,
      entry.source === 'pedal' && entry.time !== null ? formatPedalTime(entry.time) : 'App',
      entry.text, levelName(entry.level)));

    if (atBottom) scroller.scrollTop = scroller.scrollHeight;
  }

  /** @param {HTMLElement} item */
  append(item) {
    this.list.append(item);
    while (this.list.childElementCount > this.maxEntries) this.list.firstElementChild?.remove();
  }

  /**
   * @param {string} className
   * @param {string | null} when
   * @param {string} text
   * @param {string | null} level
   */
  line(className, when, text, level) {
    const li = document.createElement('li');
    li.className = className;
    if (when !== null) {
      const t = document.createElement('span');
      t.className = 'log-time';
      t.textContent = when;
      li.append(t);
    }
    if (level !== null) {
      const l = document.createElement('span');
      l.className = 'log-level';
      l.textContent = level;
      li.append(l);
    }
    const body = document.createElement('span');
    body.className = 'log-text';
    body.textContent = text;
    li.append(body);
    return li;
  }

  clear() {
    this.list.replaceChildren();
  }
}
