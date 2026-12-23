// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { entryKey, entryName } from '../model/config-draft.js';
import { button, make } from './dom.js';

/** @typedef {import('./config-editor.js').ConfigEditor} ConfigEditor */

/**
 * @typedef {object} ChainsPanelElements
 * @property {HTMLElement} section
 * @property {HTMLElement} source
 * @property { box: HTMLElement, text: HTMLElement, open: HTMLButtonElement } outdated Shown when the pedal's chains have changed since
 * @property {HTMLElement} openers The way in while no configuration is open
 * @property {HTMLButtonElement} openRunning
 * @property {HTMLElement} tools The draft's buttons, while one is open
 * @property {HTMLButtonElement} undo
 * @property {HTMLButtonElement} redo
 * @property {HTMLButtonElement} saveChain
 * @property {HTMLButtonElement} saveConfiguration
 * @property {HTMLButtonElement} upload
 * @property {HTMLButtonElement} close
 * @property {HTMLElement} status
 * @property {HTMLElement} pick
 * @property {HTMLSelectElement} chain The chain being edited
 * @property {HTMLElement} empty
 * @property {HTMLSelectElement} type The effect a new chain starts with
 * @property {HTMLButtonElement} newChain
 * @property {HTMLElement} newHint
 * @property {HTMLElement} add Where the buttons for chains from elsewhere go
 */

/**
 * The Chains tab: the chain editor, with a list of the open configuration's
 * chains to choose from and the ways to start one. It holds no draft of its
 * own: it works on the configuration editor's, with the same undo history
 * and the same upload, as the pedal takes only whole configurations.
 */
export class ChainsPanel {
  /** @param {ChainsPanelElements} els @param {ConfigEditor} host */
  constructor(els, host) {
    this.els = els;
    this.host = host;
    els.openRunning.addEventListener('click', () => void host.openRunning());
    els.undo.addEventListener('click', () => host.undo());
    els.redo.addEventListener('click', () => host.redo());
    els.saveChain.addEventListener('click', () => { if (host.chainEditor.isOpen) host.saveChain(host.chainEditor.index); });
    els.saveConfiguration.addEventListener('click', () => host.saveJson());
    els.upload.addEventListener('click', () => void host.upload());
    els.close.addEventListener('click', () => void host.close());
    els.chain.addEventListener('change', () => host.chainEditor.open(Number(els.chain.value), { focus: false }));
    els.newChain.addEventListener('click', () => void host.newChain(els.type.value));
    els.section.addEventListener('keydown', (e) => host.onKey(e));
    els.add.append(...addButtons(host));
  }

  /** Puts the focus where work starts: the choice of chain, or the way in. */
  focus() {
    const { host, els } = this;
    if (host.chainEditor.isOpen) els.chain.focus();
    else if (!host.history && !els.openRunning.disabled) els.openRunning.focus();
    else /** @type {HTMLElement | null} */ (els.section.querySelector('h2'))?.focus();
  }

  render() {
    const { els, host } = this;
    const h = host.history;
    els.openers.hidden = !!h;
    els.tools.hidden = !h;
    els.openRunning.disabled = !host.store.canRead;
    els.source.textContent = h ? host.sourceText() : 'No configuration is open for editing. A chain belongs to a configuration: starting one here reads the pedal’s first, or with no pedal connected begins an empty one.';

    const types = (host.store.types ?? []).map((t) => t.key);
    const chosen = els.type.value;
    els.type.replaceChildren(...types.map((k) => option(k, host.typeLabel(k))));
    if (types.includes(chosen)) els.type.value = chosen;
    els.type.disabled = !types.length;
    els.newChain.disabled = !types.length;
    els.newHint.hidden = types.length > 0;

    const chains = h ? h.current.entries.map((e, i) => ({ e, i })).filter(({ e }) => e.kind === 'chain') : [];
    els.pick.hidden = !chains.length;
    els.empty.hidden = !h || chains.length > 0;
    // Drawn again only when it differs, so an open list is not closed
    const wanted = chains.map(({ e, i }) => option(String(i), `${entryName(e)} (${entryKey(e)})`));
    const same = wanted.length === els.chain.options.length && wanted.every((o, n) => o.value === els.chain.options[n].value && o.text === els.chain.options[n].text);
    if (!same) els.chain.replaceChildren(...wanted);
    if (host.chainEditor.isOpen) els.chain.value = String(host.chainEditor.index);
    if (!h) return;
    els.undo.disabled = !h.canUndo;
    els.redo.disabled = !h.canRedo;
    els.saveChain.disabled = !host.chainEditor.isOpen;
    els.saveConfiguration.disabled = host.els.saveJson.disabled;
    els.upload.disabled = host.els.upload.disabled;
  }
}

/** @param {string} value @param {string} text */
function option(value, text) {
  const o = /** @type {HTMLOptionElement} */ (make('option', text));
  o.value = value;
  return o;
}

/** The buttons that add a chain made elsewhere. @param {ConfigEditor} host */
function addButtons(host) {
  return [
    button('Add chain from library…', () => void host.addFromLibrary()),
    button('Add chain from file…', () => host.els.chainFile.click()),
    button('Add chain from address…', () => void host.addFromAddress()),
  ];
}

/**
 * One line of the configuration editor's ways to add to the list, which has
 * one above the list and one below it. An effect can be in a configuration
 * once as itself, so only the missing ones are offered, and nothing when
 * none is.
 */
export class AddRow {
  /** @param {HTMLElement} container @param {ConfigEditor} host */
  constructor(container, host) {
    this.host = host;
    this.select = /** @type {HTMLSelectElement} */ (make('select'));
    const label = make('label', 'Missing effect ');
    label.append(this.select);
    this.back = make('span', undefined, 'put-back');
    this.back.append(label, button('Put back', () => host.putBack(this.select.value), 'Put back the missing effect'));
    container.append(...addButtons(host), this.back);
  }

  /** @param {string[]} missing Type keys the pedal has and the configuration has not */
  render(missing) {
    const chosen = this.select.value;
    this.select.replaceChildren(...missing.map((k) => option(k, this.host.typeLabel(k))));
    if (missing.includes(chosen)) this.select.value = chosen;
    this.back.hidden = !missing.length;
  }
}
