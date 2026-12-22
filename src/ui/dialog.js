// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * @typedef {object} ConfirmOptions
 * @property {string} title
 * @property {string[]} lines Paragraphs, set as text
 * @property {string[]} [list] Items to list, set as text
 * @property {string} confirmLabel
 * @property {{ label: string, value: string, problem: (value: string) => string | null }} [input]
 *   A text field to fill in; Confirm is disabled while it has a problem
 * @property {{ label: string, options: { value: string, label: string }[] }} [choice]
 *   A list to choose from; its value is returned as `choice`, and as `value` without an input
 * @property {boolean} [noConfirm] Show only a Close button (for information)
 */

/**
 * Asks the user to confirm a change, in a modal dialog. Cancel has the focus
 * first, and Escape cancels. All text is set with textContent.
 * @param {ConfirmOptions} options
 * @returns {Promise<{ value: string, choice?: string } | null>} Null if cancelled
 */
export function askConfirm(options) {
  const dialog = document.createElement('dialog');
  dialog.className = 'confirm';
  const titleId = `confirm-title-${Date.now()}`;
  dialog.setAttribute('aria-labelledby', titleId);

  const h = document.createElement('h2');
  h.id = titleId;
  h.textContent = options.title;
  dialog.append(h);
  for (const line of options.lines) {
    const p = document.createElement('p');
    p.textContent = line;
    dialog.append(p);
  }
  if (options.list?.length) {
    const ul = document.createElement('ul');
    for (const item of options.list) {
      const li = document.createElement('li');
      li.textContent = item;
      ul.append(li);
    }
    dialog.append(ul);
  }

  /** @type {HTMLInputElement | null} */
  let field = null;
  const problem = document.createElement('p');
  problem.className = 'field-problem';
  problem.id = `${titleId}-problem`;
  problem.setAttribute('aria-live', 'polite');
  if (options.input) {
    const label = document.createElement('label');
    label.textContent = options.input.label;
    field = document.createElement('input');
    field.type = 'text';
    field.value = options.input.value;
    field.autocomplete = 'off';
    field.spellcheck = false;
    field.setAttribute('aria-describedby', problem.id);
    label.append(' ', field);
    dialog.append(label, problem);
  }
  /** @type {HTMLSelectElement | null} */
  let select = null;
  if (options.choice) {
    const label = document.createElement('label');
    label.textContent = options.choice.label;
    select = document.createElement('select');
    for (const o of options.choice.options) {
      const option = document.createElement('option');
      option.value = o.value;
      option.textContent = o.label;
      select.append(option);
    }
    label.append(' ', select);
    dialog.append(label);
  }

  const buttons = document.createElement('div');
  buttons.className = 'buttons';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = options.noConfirm ? 'Close' : 'Cancel';
  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.className = 'confirm-action';
  confirm.textContent = options.confirmLabel;
  buttons.append(cancel);
  if (!options.noConfirm) buttons.append(confirm);
  dialog.append(buttons);

  const check = () => {
    if (!field || !options.input) return true;
    const text = options.input.problem(field.value);
    problem.textContent = text ?? '';
    field.setAttribute('aria-invalid', text ? 'true' : 'false');
    confirm.disabled = !!text;
    return !text;
  };
  field?.addEventListener('input', check);
  check();

  document.body.append(dialog);
  return new Promise((resolve) => {
    let done = false;
    /** @param {{ value: string, choice?: string } | null} result */
    const finish = (result) => {
      if (done) return;
      done = true;
      dialog.close();
      dialog.remove();
      resolve(result);
    };
    cancel.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    confirm.addEventListener('click', () => {
      if (check()) finish({ value: field?.value ?? select?.value ?? '', choice: select?.value });
    });
    field?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && check()) {
        e.preventDefault();
        finish({ value: field?.value ?? '', choice: select?.value });
      }
    });
    dialog.showModal();
    cancel.focus();
  });
}
