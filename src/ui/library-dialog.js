// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

import { make } from './dom.js';
import { askConfirm } from './dialog.js';
import { BUILT_IN_ID, LibraryFetchError } from '../model/library-fetch.js';

/** @typedef {import('../model/chain-library.js').Library} Library */
/** @typedef {import('../model/chain-library.js').LibraryChain} LibraryChain */
/** @typedef {import('../model/chain-library.js').Offer} Offer */
/** @typedef {import('../model/library-fetch.js').LibraryShelf} LibraryShelf */
/** @typedef {import('../model/library-fetch.js').LoadedLibrary} LoadedLibrary */

/** @param {unknown} err */
const message = (err) => (err instanceof LibraryFetchError ? err.message : `Something went wrong: ${/** @type {Error} */ (err)?.message ?? err}`);

/**
 * Add chain from library: a modal dialog with a choice of library (the one
 * kept with the app, and those the user has added), Refresh, Add library and
 * Remove library, and the chosen library's chains, each with its credits, the
 * effect types it uses and the firmware it needs, and an Add button, or why it
 * cannot be added. A library is fetched only when the user picks it or
 * presses Refresh. Everything from a library is set as text.
 * Resolves with the library and chain chosen, or null if closed.
 * @param {{ shelf: LibraryShelf, offer: (chain: LibraryChain) => Offer }} options
 * @returns {Promise<{ id: string, chain: LibraryChain, library: Library } | null>}
 */
export function chooseLibraryChain({ shelf, offer }) {
  const dialog = /** @type {HTMLDialogElement} */ (make('dialog', undefined, 'confirm library'));
  const titleId = `library-title-${Date.now()}`;
  dialog.setAttribute('aria-labelledby', titleId);
  const h = make('h2', 'Add chain from library');
  h.id = titleId;

  const pick = make('div', undefined, 'library-pick');
  const label = make('label', 'Library ');
  const select = /** @type {HTMLSelectElement} */ (make('select'));
  label.append(select);
  /** @param {string} text */
  const btn = (text) => {
    const b = /** @type {HTMLButtonElement} */ (make('button', text));
    b.type = 'button';
    return b;
  };
  const refresh = btn('Refresh');
  const addLibrary = btn('Add library…');
  const removeLibrary = btn('Remove library');
  pick.append(label, refresh, addLibrary, removeLibrary);

  const status = make('p', undefined, 'hint');
  status.setAttribute('role', 'status');
  const description = make('p');
  const problems = make('ul', undefined, 'problem-text');
  const list = make('ul', undefined, 'library-chains');
  list.setAttribute('aria-labelledby', titleId);

  const buttons = make('div', undefined, 'buttons');
  const close = btn('Close');
  buttons.append(close);
  dialog.append(h, make('p', 'A chain goes in at the end, renamed if its key is taken. Each is shared by its author under the licence it names: keep the credit if you share it on.'),
    pick, status, description, problems, list, buttons);

  /** @type {(r: { id: string, chain: LibraryChain, library: Library } | null) => void} */
  let finish = () => {};
  let busy = false;
  /** Each load's number, so only the latest one draws. */
  let shown = 0;

  const fillSources = () => {
    select.replaceChildren(...shelf.sources().map((s) => {
      const o = /** @type {HTMLOptionElement} */ (make('option', s.id === BUILT_IN_ID ? `${s.name} (kept with the app)` : `${s.name} (${new URL(s.id).host})`));
      o.value = s.id;
      return o;
    }));
    select.value = shelf.lastId;
  };

  const setControls = () => {
    const builtIn = select.value === BUILT_IN_ID;
    refresh.textContent = builtIn ? 'Refresh from DaisyChains' : 'Refresh';
    removeLibrary.disabled = busy || builtIn;
    for (const b of [refresh, addLibrary]) b.disabled = busy;
  };

  /** @param {string} id @param {LoadedLibrary} loaded */
  const draw = (id, loaded) => {
    const { library } = loaded;
    status.textContent = loaded.address
      ? `${library.name}, fetched from ${loaded.address.host} during this visit.`
      : `${library.name}, the copy kept with the app (it needs no network). Refresh from DaisyChains fetches its latest chains.`;
    description.textContent = library.description;
    description.hidden = !library.description;
    problems.replaceChildren(...loaded.problems.map((p) => make('li', p)));
    problems.hidden = !loaded.problems.length;
    const items = library.chains.map((chain) => {
      const o = offer(chain);
      const li = make('li', undefined, 'library-chain');
      const nameId = `${titleId}-${chain.key}`;
      const name = make('h3', chain.name);
      name.id = nameId;
      li.setAttribute('aria-labelledby', nameId);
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
      if (o.ok) {
        const add = btn(`Add ${chain.name}`);
        add.addEventListener('click', () => finish({ id, chain, library }));
        li.append(add);
        if (o.note) li.append(make('p', o.note, 'hint'));
      } else {
        const why = make('ul', undefined, 'problem-text');
        why.setAttribute('aria-label', `Why ${chain.name} cannot be added`);
        for (const r of o.reasons) why.append(make('li', r));
        li.append(make('p', 'Cannot be added to this pedal’s configuration:'), why);
      }
      return li;
    });
    list.replaceChildren(...(items.length ? items : [make('li', 'This library has no chains that can be read.')]));
  };

  /** Shows a library, reading or fetching it first. @param {string} id @param {boolean} [again] */
  const show = async (id, again = false) => {
    const mine = ++shown;
    busy = true;
    setControls();
    const source = shelf.sources().find((s) => s.id === id);
    if (again || !shelf.loaded.has(id)) {
      status.textContent = id === BUILT_IN_ID && !again ? 'Reading…' : `Fetching ${source?.name ?? 'the library'}…`;
    }
    try {
      const loaded = await shelf.load(id, again);
      if (mine !== shown) return;
      shelf.lastId = id;
      fillSources();
      draw(id, loaded);
    } catch (err) {
      if (mine !== shown) return;
      // Keep what was shown before a failed Refresh; otherwise show nothing.
      const before = shelf.loaded.get(id);
      if (before) draw(id, before);
      else { list.replaceChildren(); problems.hidden = true; description.hidden = true; }
      status.textContent = message(err);
    } finally {
      if (mine === shown) {
        busy = false;
        setControls();
      }
    }
  };

  select.addEventListener('change', () => void show(select.value));
  refresh.addEventListener('click', () => void show(select.value, true));
  addLibrary.addEventListener('click', async () => {
    const r = await askConfirm({
      title: 'Add a chain library',
      lines: [
        'The address of a library’s index.json, or of the folder that holds it, such as https://example.github.io/my-chains/.',
        'Its index is fetched now and whenever you pick it here or press Refresh; the site sees your IP address, as any site you visit does. Nothing else is sent. The address is remembered on this device.',
      ],
      input: { label: 'Address', value: '', problem: (t) => shelf.addProblem(t) },
      confirmLabel: 'Add and fetch',
    });
    if (!r) return;
    const added = shelf.add(r.value);
    if (!added.id) { status.textContent = added.problem; return; }
    fillSources();
    select.value = added.id;
    await show(added.id);
  });
  removeLibrary.addEventListener('click', async () => {
    const id = select.value;
    const source = shelf.sources().find((s) => s.id === id);
    if (!source || id === BUILT_IN_ID) return;
    const r = await askConfirm({
      title: 'Remove this library?',
      lines: [`${source.name} (${source.address}) is taken off the list on this device. Chains already added to a configuration stay there.`],
      confirmLabel: 'Remove library',
    });
    if (!r) return;
    shelf.remove(id);
    fillSources();
    await show(BUILT_IN_ID);
  });

  document.body.append(dialog);
  fillSources();
  setControls();

  return new Promise((resolve) => {
    let done = false;
    finish = (r) => {
      if (done) return;
      done = true;
      dialog.close();
      dialog.remove();
      resolve(r);
    };
    close.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    dialog.showModal();
    select.focus();
    void show(shelf.lastId).then(() => {
      // Move to the first chain only if the user has not moved on meanwhile.
      if (document.activeElement === select) /** @type {HTMLButtonElement | null} */ (list.querySelector('button'))?.focus();
    });
  });
}
