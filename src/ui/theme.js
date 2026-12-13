// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * The light, dark or system theme, as the web app style standard asks: light
 * unless the user chooses otherwise, and the choice kept for next time. A
 * small script in index.html applies the kept choice before the styles, so
 * the page does not flash; this module keeps the menu in step and stores
 * changes.
 */

export const THEME_KEY = 'daisycontrol-theme';
export const THEMES = /** @type {const} */ (['light', 'dark', 'auto']);

/**
 * A stored theme, or light for anything else.
 * @param {string | null | undefined} value
 * @returns {'light' | 'dark' | 'auto'}
 */
export function themeFrom(value) {
  return value === 'dark' || value === 'auto' ? value : 'light';
}

/**
 * @param {HTMLSelectElement} select
 * @param {HTMLElement} root The element that carries data-theme
 * @param {Pick<Storage, 'getItem' | 'setItem'> | null} storage
 */
export function startTheme(select, root, storage) {
  let stored = null;
  try {
    stored = storage?.getItem(THEME_KEY) ?? null;
  } catch {
    // Storage can be refused (a private window, say): the theme is then not kept.
  }
  const theme = themeFrom(stored);
  root.dataset.theme = theme;
  select.value = theme;
  select.addEventListener('change', () => {
    const chosen = themeFrom(select.value);
    root.dataset.theme = chosen;
    try {
      storage?.setItem(THEME_KEY, chosen);
    } catch {
      // As above: the choice applies now but is not kept.
    }
  });
}
