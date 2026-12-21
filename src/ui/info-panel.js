// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { bootloaderName, platformName } from '../model/connection.js';

/**
 * The rows the firmware panel shows for INFO.
 * @param {{ firmwareName: string, firmwareVersion: string, platform: number, bootloader: number, protocolVersion: number, features?: import('../link/protocol.js').Features }} info
 * @returns {[string, string][]}
 */
export function infoRows(info) {
  return [
    ['Firmware', info.firmwareName || '(no name)'],
    ['Version', info.firmwareVersion || '(no version)'],
    ['Platform', platformName(info.platform)],
    ['Bootloader', bootloaderName(info.bootloader)],
    ['Protocol version', String(info.protocolVersion)],
  ];
}

/**
 * Fills a <dl> with INFO, or empties it.
 * @param {HTMLElement} dl
 * @param {Parameters<typeof infoRows>[0] | null} info
 */
export function renderInfo(dl, info) {
  dl.replaceChildren();
  if (!info) return;
  for (const [term, value] of infoRows(info)) {
    const dt = document.createElement('dt');
    dt.textContent = term;
    const dd = document.createElement('dd');
    dd.textContent = value;
    dl.append(dt, dd);
  }
}
