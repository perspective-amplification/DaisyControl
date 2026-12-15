// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { make } from './dom.js';

/** @typedef {import('../model/chain-library.js').Library} Library */
/** @typedef {import('../model/chain-library.js').LibraryChain} LibraryChain */
/** @typedef {import('../model/chain-library.js').Offer} Offer */

/**
 * Shows a chain library's chains in a modal dialog, each with its credits,
 * the effect types it uses and the firmware it needs, and an Add button, or
 * why it cannot be added. Resolves with the chain chosen, or null if closed.
 * Everything from the library is set as text.
 * @param {{ library: Library, offers: Map<string, Offer>, problems: string[] }} options
 * @returns {Promise<LibraryChain | null>}
 */
export function chooseLibraryChain({ library, offers, problems }) {
  const dialog = /** @type {HTMLDialogElement} */ (make('dialog', undefined, 'confirm library'));
  const titleId = `library-title-${Date.now()}`;
  dialog.setAttribute('aria-labelledby', titleId);
  const h = make('h2', `Add chain from library: ${library.name}`);
  h.id = titleId;
  dialog.append(h);
  if (library.description) dialog.append(make('p', library.description, 'hint'));
  dialog.append(make('p', 'A chain goes in at the end, renamed if its key is taken. Each is shared by its author under the licence it names: keep the credit if you share it on.'));
  if (problems.length) {
    const ul = make('ul', undefined, 'problem-text');
    for (const p of problems) ul.append(make('li', p));
    dialog.append(ul);
  }

  /** @type {(chain: LibraryChain | null) => void} */
  let finish = () => {};
  const list = make('ul', undefined, 'library-chains');
  for (const chain of library.chains) {
    const offer = offers.get(chain.key) ?? { ok: false, reasons: ['Not checked.'], note: null };
    const li = make('li', undefined, 'library-chain');
    const nameId = `${titleId}-${chain.key}`;
    const name = make('h3', chain.name);
    name.id = nameId;
    li.append(name);
    if (chain.note) li.append(make('p', chain.note));
    const facts = make('dl', undefined, 'library-facts');
    /** @param {string} term @param {string} value @param {string} [cls] */
    const fact = (term, value, cls) => facts.append(make('dt', term), make('dd', value, cls));
    fact('Author', chain.author);
    fact('Licence', chain.licence);
    fact('Effects', chain.effects.join(', '), 'mono');
    fact('Needs', `DaisyFX v${chain.requires} or later`);
    li.append(facts);
    if (offer.ok) {
      const add = /** @type {HTMLButtonElement} */ (make('button', `Add ${chain.name}`));
      add.type = 'button';
      add.addEventListener('click', () => finish(chain));
      li.append(add);
      if (offer.note) li.append(make('p', offer.note, 'hint'));
    } else {
      const why = make('ul', undefined, 'problem-text');
      why.setAttribute('aria-label', `Why ${chain.name} cannot be added`);
      for (const r of offer.reasons) why.append(make('li', r));
      li.append(make('p', 'Cannot be added to this pedal’s configuration:'), why);
    }
    li.setAttribute('aria-labelledby', nameId);
    list.append(li);
  }
  if (!library.chains.length) list.append(make('li', 'This library has no chains that can be read.'));
  dialog.append(list);

  const buttons = make('div', undefined, 'buttons');
  const close = /** @type {HTMLButtonElement} */ (make('button', 'Close'));
  close.type = 'button';
  buttons.append(close);
  dialog.append(buttons);
  document.body.append(dialog);

  return new Promise((resolve) => {
    let done = false;
    finish = (chain) => {
      if (done) return;
      done = true;
      dialog.close();
      dialog.remove();
      resolve(chain);
    };
    close.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    dialog.showModal();
    const first = /** @type {HTMLButtonElement | null} */ (list.querySelector('button'));
    (first ?? close).focus();
  });
}
