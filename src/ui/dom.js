// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Small helpers for building the page. Text is always set with textContent.
 */

/** @param {string} tag @param {string} [text] @param {string} [cls] */
export function make(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

/** @param {string} text @param {() => void} action @param {string} [label] */
export function button(text, action, label) {
  const b = /** @type {HTMLButtonElement} */ (make('button', text));
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  b.addEventListener('click', action);
  return b;
}

/**
 * The focus key (data-focus) of the focused element inside a container, so
 * the same control can take the focus again after it is drawn anew.
 * @param {HTMLElement} container
 */
export function focusedKey(container) {
  const a = /** @type {HTMLElement | null} */ (document.activeElement);
  return a && container.contains(a) ? (a.dataset.focus ?? null) : null;
}

/** @param {HTMLElement} container @param {string | null} key */
export function refocus(container, key) {
  if (!key) return;
  /** @type {HTMLElement | null} */ (container.querySelector(`[data-focus="${CSS.escape(key)}"]`))?.focus();
}

/**
 * A select with options given as [value, text] pairs.
 * @param {[string, string][]} options @param {string} value
 */
export function selectOf(options, value) {
  const sel = /** @type {HTMLSelectElement} */ (make('select'));
  for (const [v, t] of options) {
    const o = /** @type {HTMLOptionElement} */ (make('option', t));
    o.value = v;
    sel.append(o);
  }
  sel.value = value;
  return sel;
}

/** Saves a file through the browser. @param {Blob} blob @param {string} name */
export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = /** @type {HTMLAnchorElement} */ (make('a'));
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
