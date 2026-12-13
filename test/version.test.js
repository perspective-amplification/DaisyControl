// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME, APP_VERSION, versionInSource } from '../src/version.js';
import { releaseNotes, releaseProblems } from '../tools/release.js';
import { updateText } from '../src/ui/app-update.js';
import { makeBackup, parseBackup } from '../src/model/sound-backup.js';
import { draftJson, newDraft, openFile } from '../src/model/config-draft.js';
import { compileConfiguration } from '../src/model/chain-json.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = (name) => readFileSync(path.join(root, name), 'utf8');

test('the app’s version is one, in src/version.js, package.json and the changelog', () => {
  assert.match(APP_VERSION, /^v\d+\.\d+\.\d+$/);
  assert.equal(APP_NAME, 'DaisyControl');
  assert.equal(`v${JSON.parse(file('package.json')).version}`, APP_VERSION);
  assert.equal(versionInSource(file('src/version.js')), APP_VERSION, 'the service worker can read it from the file');
  assert.ok(releaseNotes(file('CHANGELOG.md'), APP_VERSION), 'CHANGELOG.md has notes for this version');
});

test('a release tag must be the app’s version and have notes', () => {
  const changelog = '# Changelog\n\n## v1.1.0\n\n- Something new.\n\n## v1.0.0\n\nThe first.\n';
  assert.equal(releaseNotes(changelog, 'v1.1.0'), '- Something new.');
  assert.equal(releaseNotes(changelog, 'v1.0.0'), 'The first.');
  assert.equal(releaseNotes(changelog, 'v1.0.1'), null);
  assert.equal(releaseNotes('## v2.0.0\n\n## v1.0.0\nx', 'v2.0.0'), null, 'an empty section is no notes');
  const repo = { appVersion: 'v1.1.0', packageVersion: '1.1.0', changelog };
  assert.deepEqual(releaseProblems('v1.1.0', repo), []);
  assert.equal(releaseProblems('v1.0.0', repo).length, 2, 'not the version in either file');
  assert.match(releaseProblems('v1.1.0', { ...repo, packageVersion: '1.0.0' })[0], /package.json says 1.0.0/);
  assert.match(releaseProblems('v1.1.0', { ...repo, changelog: '' })[0], /no notes under "## v1.1.0"/);
  assert.match(releaseProblems('1.1.0', repo)[0], /not vMAJOR.MINOR.PATCH/);
});

test('the Reload offer names the new version when it is known', () => {
  assert.match(updateText('v9.9.9'), new RegExp(`^DaisyControl v9.9.9 is ready \\(this is ${APP_VERSION}\\)\\.`));
  assert.match(updateText(null), /^A new version of DaisyControl is ready\./);
  assert.match(updateText('<b>v1</b>'), /^A new version/, 'anything but a version is not shown');
  assert.match(updateText(APP_VERSION), /^A new version/);
});

test('sound backups and configuration JSON say which app wrote them, and readers do not check it', () => {
  const sound = { chain: 'demo_delay', name: 'One', flags: 0, schemaVersion: 1, values: [] };
  const backup = JSON.parse(makeBackup([sound], null, () => null));
  assert.deepEqual(backup.app, { name: 'DaisyControl', version: APP_VERSION });
  assert.equal(backup.version, 1, 'still version 1: older apps ignore the field');
  assert.equal(parseBackup(JSON.stringify({ ...backup, app: 'anything' })).sounds.length, 1);

  const d = newDraft('With app');
  const { json } = draftJson({ ...d, entries: [{ kind: 'effect', key: 'demo_delay' }] });
  assert.deepEqual(json?.app, { name: 'DaisyControl', version: APP_VERSION });
  assert.deepEqual(compileConfiguration(json).problems, []);
  assert.deepEqual(openFile('c.json', new TextEncoder().encode(JSON.stringify(json))).problems, []);
  assert.match(compileConfiguration({ ...json, app: 'DaisyControl' }).problems[0].text, /app is not an object/);
});
