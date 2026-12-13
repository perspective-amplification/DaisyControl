// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner
// @ts-check

/**
 * Checks a release tag and writes its notes (phase 13c), for the release
 * workflow: the tag must be the app's version in src/version.js and
 * package.json's (without the "v"), and CHANGELOG.md must have a section for
 * it, whose text becomes the GitHub release's notes. Run from the repository
 * root: `node tools/release.js v1.0.0 > notes.md`. Node only: the browser
 * never loads it.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { APP_VERSION } from '../src/version.js';

/**
 * The notes of a version: the text under its `## vX.Y.Z` heading in the
 * changelog, up to the next `## ` heading, trimmed; null if there is none or
 * it is empty.
 * @param {string} changelog
 * @param {string} version Such as v1.0.0
 */
export function releaseNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l === `## ${version}` || l.startsWith(`## ${version} `));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  const text = lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
  return text || null;
}

/**
 * Why a tag cannot be released, or none.
 * @param {string} tag
 * @param {{ appVersion: string, packageVersion: string, changelog: string }} repo
 * @returns {string[]}
 */
export function releaseProblems(tag, repo) {
  const problems = [];
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) problems.push(`The tag ${tag} is not vMAJOR.MINOR.PATCH.`);
  if (repo.appVersion !== tag) problems.push(`src/version.js says ${repo.appVersion}, not ${tag}.`);
  if (`v${repo.packageVersion}` !== tag) problems.push(`package.json says ${repo.packageVersion}, not ${tag.replace(/^v/, '')}.`);
  if (!releaseNotes(repo.changelog, tag)) problems.push(`CHANGELOG.md has no notes under "## ${tag}".`);
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tag = process.argv[2] ?? '';
  const changelog = readFileSync('CHANGELOG.md', 'utf8');
  const packageVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const problems = releaseProblems(tag, { appVersion: APP_VERSION, packageVersion, changelog });
  if (problems.length) {
    for (const p of problems) console.error(`::error::${p}`);
    process.exit(1);
  }
  process.stdout.write(`${releaseNotes(changelog, tag)}\n`);
}
