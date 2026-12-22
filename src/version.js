// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * DaisyControl's own version (phase 13c), the one place it is set. A release
 * is tagged with it, and the release workflow refuses a tag that is not this
 * (and `package.json`'s version without the "v"). Shown on the page and
 * written into the files the app saves, for information only: nothing checks
 * it when reading a file.
 */
export const APP_NAME = 'DaisyControl';
export const APP_VERSION = 'v1.16.0';

/**
 * The version in the text of this file, as the service worker reads it from
 * a newer copy before it is applied; null if it is not there.
 * @param {string} text
 */
export function versionInSource(text) {
  return /export const APP_VERSION = '(v\d+\.\d+\.\d+)';/.exec(text)?.[1] ?? null;
}
