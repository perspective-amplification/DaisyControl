// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import {
  bytesText, chainCostRows, checkConfigurationFile, configurationFileName, limitsLines, sourceText, typeCostRows,
} from '../model/configuration.js';
import { askConfirm } from './dialog.js';
import { chainsByKey, draftBytes, openFile } from '../model/config-draft.js';

/** @typedef {import('../model/configuration.js').ConfigurationStore} ConfigurationStore */
/** @typedef {import('../model/configuration.js').FileCheck} FileCheck */
/** @typedef {import('../model/session.js').PedalSession} PedalSession */

/**
 * @typedef {object} ConfigurationPanelElements
 * @property {HTMLElement} section
 * @property {HTMLElement} source
 * @property {HTMLElement} status
 * @property {HTMLElement} message
 * @property {HTMLButtonElement} download
 * @property {HTMLButtonElement} upload
 * @property {HTMLInputElement} file
 * @property {HTMLButtonElement} refresh
 * @property {HTMLElement} limits
 * @property {HTMLElement} chains
 * @property {HTMLElement} types
 */

/** @param {string[]} cells @param {string} [lastClass] */
function row(cells, lastClass) {
  const tr = document.createElement('tr');
  cells.forEach((text, i) => {
    const td = document.createElement(i === 0 ? 'th' : 'td');
    if (i === 0) td.setAttribute('scope', 'row');
    td.textContent = text;
    if (lastClass && i === cells.length - 1) td.className = lastClass;
    tr.append(td);
  });
  return tr;
}

/**
 * The lines of the confirmation for replacing the configuration.
 * @param {NonNullable<FileCheck['configuration']>} cfg
 * @param {string} fileName
 * @param {number | null} chainsNow Chains in the pedal's effect list now
 * @param {number | null} [soundsNow] Sounds in the pedal's list now
 */
export function uploadConfirmLines(cfg, fileName, chainsNow, soundsNow = null) {
  const now = chainsNow === null ? 'the pedal’s chains' : `the pedal’s ${chainsNow} chains`;
  const lines = [`This replaces ${now} with the ${cfg.chains.length} in ${fileName}.`];
  if (cfg.sounds.length) {
    lines.push(`It also replaces the pedal’s sound list with its ${cfg.sounds.length} sounds. Sounds on the pedal that are not backed up are lost.`);
    if (soundsNow !== null && soundsNow > cfg.sounds.length) {
      const n = soundsNow - cfg.sounds.length;
      lines.push(`The pedal has ${soundsNow} sounds now, so at least ${n} ${n === 1 ? 'is' : 'are'} not in it: back them up first (Sounds, Back up to file) if you want them. Sounds on chains the running configuration does not have are left out when it is read.`);
    }
  } else {
    lines.push('It has no sounds, so the pedal’s sound list stays as it is. Sounds on chains it does not have will show as invalid.');
  }
  lines.push('The pedal stores it, passes audio through dry and restarts to build it. Unsaved edits to the current sound are lost. The configuration it runs now stays stored as the previous one.');
  return lines;
}

/**
 * The Configuration section: where the running configuration came from,
 * downloading it, uploading one from a file (after a confirmation), and the
 * pedal's limits and costs. Pedal-supplied text is set with textContent.
 */
export class ConfigurationPanel {
  /**
   * @param {ConfigurationPanelElements} els
   * @param {ConfigurationStore} store
   * @param {PedalSession} session
   */
  constructor(els, store, session) {
    this.els = els;
    this.store = store;
    this.session = session;
    els.download.addEventListener('click', () => void this.download());
    els.upload.addEventListener('click', () => els.file.click());
    els.file.addEventListener('change', () => void this.chooseFile());
    els.refresh.addEventListener('click', () => void store.refreshCosts());
    store.on('change', () => this.render());
    store.on('message', (m) => {
      els.message.textContent = m?.text ?? '';
      els.message.classList.toggle('problem', m?.kind === 'problem');
      els.message.hidden = !m;
    });
    this.render();
  }

  render() {
    const { els, store, session } = this;
    const show = !!store.running || store.phase === 'restarting';
    els.section.hidden = !show;
    if (!show) return;
    const r = store.running;
    els.source.textContent = r ? `${sourceText(r.source)} The record is ${bytesText(r.total)}.` : '…';
    els.status.textContent = store.progress ?? (store.phase === 'reading' ? 'Reading the configuration…' : '');
    els.download.disabled = !store.canRead;
    els.upload.disabled = !store.canUpload || !store.types;
    els.refresh.disabled = !store.canRead;

    const limits = store.limits;
    els.limits.replaceChildren(...(limits ? limitsLines(limits) : ['Reading…']).map((t) => {
      const p = document.createElement('p');
      p.textContent = t;
      return p;
    }));
    els.chains.replaceChildren(...(limits && store.chainCosts
      ? chainCostRows(store.chainCosts, session.effects ?? [], limits)
        .map((c) => row([c.name, c.defaultCost, c.maxCost, c.heap, c.external, c.note], c.level === 'ok' ? undefined : 'problem'))
      : []));
    els.types.replaceChildren(...(store.types
      ? typeCostRows(store.types).map((t) => {
        const tr = row([t.key, t.use, t.defaultCost, t.maxCost, t.heap, t.external]);
        if (t.full) tr.children[1].append(' (full)');
        return tr;
      })
      : []));
  }

  async download() {
    const got = await this.store.read();
    if (!got) return;
    const name = configurationFileName(got.configuration.name);
    const url = URL.createObjectURL(new Blob([/** @type {BlobPart} */ (got.bytes)], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const c = got.configuration;
    this.store.message(`Saved the configuration “${c.name}” (${c.chains.length} chains, ${c.sounds.length} sounds, ${bytesText(got.bytes.length)}) to ${name}.`, 'notice');
  }

  async chooseFile() {
    const { els, store, session } = this;
    const file = els.file.files?.[0];
    els.file.value = '';
    if (!file) return;
    store.message(null);
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (err) {
      store.message(`Could not read ${file.name}: ${/** @type {Error} */ (err).message}`);
      return;
    }
    if (/\.json$/i.test(file.name) || bytes[0] === 0x7b) {
      // DaisyFX's JSON form: compile it to the record, as chainc.py would,
      // filling in chains named only by key from the pedal's.
      let opened = openFile(file.name, bytes);
      if (!opened.draft && opened.problems.some((p) => /named only by its key/.test(p)) && store.canRead) {
        const got = await store.read();
        if (got) opened = openFile(file.name, bytes, { chains: chainsByKey(got.configuration) });
      }
      const built = opened.draft ? draftBytes(opened.draft) : null;
      if (!built?.bytes) {
        await askConfirm({
          title: 'This configuration cannot be sent',
          lines: [`${file.name} is not sent to the pedal:`],
          list: built ? built.problems.map((p) => p.text) : opened.problems,
          confirmLabel: 'Close',
          noConfirm: true,
        });
        return;
      }
      bytes = built.bytes;
    }
    const check = checkConfigurationFile(bytes, { limits: store.limits, types: store.types });
    if (!check.configuration || check.problems.length) {
      await askConfirm({
        title: 'This configuration cannot be sent',
        lines: [`${file.name} is not sent to the pedal:`],
        list: check.problems,
        confirmLabel: 'Close',
        noConfirm: true,
      });
      return;
    }
    const cfg = check.configuration;
    // Read just before asking, so the pedal refuses the upload if its sounds
    // change while the question is open (protocol version 16).
    const listVersion = await store.listVersion();
    if (listVersion === null) return;
    const lines = uploadConfirmLines(cfg, file.name, session.effects?.length ?? null, session.state?.soundCount ?? null);
    if (check.warnings.length) lines.push('Estimates to be aware of:');
    const answer = await askConfirm({
      title: `Replace the pedal’s configuration with “${cfg.name}”?`,
      lines,
      list: check.warnings,
      confirmLabel: 'Replace and restart',
    });
    if (!answer) return;
    await store.upload(bytes, cfg.name, listVersion);
  }
}
