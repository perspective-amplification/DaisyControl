// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  APP_ADDRESS, FirmwareError, MAX_APP_SIZE, STORAGE_BASE, checkFile, checkWriteRange, chooseInterface, compareVersions,
  parseIdentity, parseIndex, parseVersion, releasesFor, sha256Hex, verifyDownload,
} from '../src/firmware/checks.js';
import { Bootloader, Platform } from '../src/link/protocol.js';
import { FAKE_MEMORY_MAP } from '../src/fake/fake-dfu.js';
import { makeFirmware } from './helpers.js';

const pedal = { firmwareName: 'DaisyFX', firmwareVersion: 'v0.3.0', platform: Platform.STEREO, bootloader: Bootloader.V6_1_OR_LATER };

test('identity record', () => {
  const id = parseIdentity(makeFirmware({ platform: 2, version: 'v0.4.0-3-gabc1234-dirty' }));
  assert.deepEqual(id, { platform: 2, name: 'DaisyFX', version: 'v0.4.0-3-gabc1234-dirty', offset: 1024 });
  assert.throws(() => parseIdentity(new Uint8Array(500)), /no identity record/);
  assert.throws(() => parseIdentity(makeFirmware({ records: 2 })), /more than one/);
  assert.throws(() => parseIdentity(makeFirmware().subarray(0, 1100)), /cut short/);
});

test('versions', () => {
  assert.deepEqual(parseVersion('v0.4.0'), { release: [0, 4, 0], ahead: 0, dirty: false });
  assert.deepEqual(parseVersion('v0.4.0-1-g8e30c4b'), { release: [0, 4, 0], ahead: 1, dirty: false });
  assert.equal(parseVersion('8e30c4b'), null);
  assert.ok(compareVersions('v0.4.0', 'v0.3.0') > 0);
  assert.ok(compareVersions('v0.10.0', 'v0.9.9') > 0);
  assert.ok(compareVersions('v0.4.0', 'v0.4.0-1-g8e30c4b') < 0, 'a development build is newer than its release');
  assert.equal(compareVersions('v0.4.0', 'v0.4.0'), 0);
  assert.equal(compareVersions('v0.4.0', 'abc'), null);
});

test('file checks against the pedal', () => {
  const ok = makeFirmware({ version: 'v0.4.0' });
  assert.deepEqual(checkFile(ok, parseIdentity(ok), pedal), { errors: [], warnings: [] });

  const same = checkFile(ok, parseIdentity(ok), { ...pedal, firmwareVersion: 'v0.4.0' });
  assert.match(same.warnings[0], /already runs v0.4.0/);
  const older = checkFile(ok, parseIdentity(ok), { ...pedal, firmwareVersion: 'v0.4.0-1-g8e30c4b' });
  assert.match(older.warnings[0], /older than/);
  assert.match(older.warnings[0], /back up the sounds and the configuration first/);

  const amp = makeFirmware({ platform: 2 });
  assert.match(checkFile(amp, parseIdentity(amp), pedal).errors[0], /Amp build; the pedal is the Stereo build. To switch the pedal to the Amp build, choose it under Build first/);
  const other = makeFirmware({ name: 'Other' });
  assert.match(checkFile(other, parseIdentity(other), pedal).errors[0], /Other firmware; the pedal runs DaisyFX/);
  assert.match(checkFile(ok, parseIdentity(ok), { ...pedal, bootloader: Bootloader.NONE }).errors[0], /no Daisy bootloader/);
  const big = makeFirmware({ size: MAX_APP_SIZE + 1 });
  assert.match(checkFile(big, parseIdentity(big), pedal).errors[0], /at most 491520 bytes/);
  const unknown = makeFirmware({ platform: 9 });
  assert.ok(checkFile(unknown, parseIdentity(unknown), pedal).errors.some((e) => /unknown platform/.test(e)));
});

test('switching builds: the other build’s file only when the user chose that build', () => {
  const amp = makeFirmware({ platform: Platform.AMP, version: 'v0.4.0' });
  const stereo = makeFirmware({ platform: Platform.STEREO, version: 'v0.4.0' });
  // Choosing the pedal's own build is the same as choosing nothing
  assert.equal(checkFile(amp, parseIdentity(amp), pedal, Platform.STEREO).errors.length, 1);
  assert.deepEqual(checkFile(stereo, parseIdentity(stereo), pedal, Platform.STEREO), { errors: [], warnings: [] });

  const toAmp = checkFile(amp, parseIdentity(amp), pedal, Platform.AMP);
  assert.deepEqual(toAmp.errors, []);
  assert.match(toAmp.warnings[0], /^This switches the pedal from the Stereo build to the Amp build. Its sounds, configuration, settings and cab impulse responses are kept/);
  assert.match(toAmp.warnings[0], /cab settings start from their defaults/);
  // Chose amp, but the file is stereo
  assert.match(checkFile(stereo, parseIdentity(stereo), pedal, Platform.AMP).errors[0], /Stereo build, not the Amp build you chose/);

  // Every other check still applies to a switch
  const other = makeFirmware({ platform: Platform.AMP, name: 'Other' });
  assert.match(checkFile(other, parseIdentity(other), pedal, Platform.AMP).errors[0], /Other firmware; the pedal runs DaisyFX/);
  const big = makeFirmware({ platform: Platform.AMP, size: MAX_APP_SIZE + 1 });
  assert.match(checkFile(big, parseIdentity(big), pedal, Platform.AMP).errors[0], /at most 491520 bytes/);
  assert.match(checkFile(amp, parseIdentity(amp), { ...pedal, bootloader: Bootloader.NONE }, Platform.AMP).errors[0], /no Daisy bootloader/);

  const back = checkFile(stereo, parseIdentity(stereo), { ...pedal, platform: Platform.AMP }, Platform.STEREO);
  assert.deepEqual(back.errors, []);
  assert.match(back.warnings[0], /from the Amp build to the Stereo build/);
  assert.match(back.warnings[0], /ignores the amp build’s cab settings/);
});

test('file checks for recovery, against the build the user chose', () => {
  const ok = makeFirmware({ platform: 1 });
  assert.deepEqual(checkFile(ok, parseIdentity(ok), null, Platform.STEREO).errors, []);
  assert.match(checkFile(ok, parseIdentity(ok), null, Platform.AMP).errors[0], /not the Amp build you chose/);
  assert.match(checkFile(ok, parseIdentity(ok), null, null).errors[0], /Choose which build/);
});

const INDEX_URL = 'https://example.test/DaisyFX/firmware/index.json';
const hash = 'a'.repeat(64);

test('release index', () => {
  assert.throws(() => parseIndex({ schema: 2, releases: [] }, INDEX_URL), /schema 2/);
  assert.throws(() => parseIndex([], INDEX_URL), FirmwareError);
  const releases = parseIndex({
    schema: 1,
    releases: [
      { version: 'v0.4.0', date: '2026-12-09', notice_url: 'v0.4.0/NOTICE.txt', files: [
        { platform: 'stereo', platform_id: 1, url: 'v0.4.0/s.bin', size: 10, sha256: hash.toUpperCase() },
        { platform: 'amp', platform_id: 2, url: 'https://elsewhere.test/a.bin', size: 10, sha256: hash },
        { platform: 'amp', platform_id: 2, url: 'v0.4.0/a.bin', size: 10, sha256: 'short' },
      ] },
      { version: 'v0.3.0', files: [{ platform: 'amp', platform_id: 2, url: 'v0.3.0/a.bin', size: 10, sha256: hash }] },
      { nonsense: true },
    ],
  }, INDEX_URL);
  assert.equal(releases.length, 2);
  assert.deepEqual(releases[0].files, [{ platform: 'stereo', platformId: 1, url: 'https://example.test/DaisyFX/firmware/v0.4.0/s.bin', size: 10, sha256: hash }]);
  assert.equal(releases[0].noticeUrl, 'https://example.test/DaisyFX/firmware/v0.4.0/NOTICE.txt');
  assert.deepEqual(releasesFor(releases, 2).map((r) => r.release.version), ['v0.3.0'], 'off-site and malformed files are left out');
  assert.deepEqual(releasesFor(releases, 1).map((r) => r.release.version), ['v0.4.0']);
});

test('downloads are checked by size and SHA-256', async () => {
  const bytes = new TextEncoder().encode('abc');
  const sha = await sha256Hex(bytes);
  assert.equal(sha, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  await verifyDownload(bytes, { size: 3, sha256: sha });
  await assert.rejects(verifyDownload(bytes, { size: 4, sha256: sha }), /says 4/);
  await assert.rejects(verifyDownload(bytes, { size: 3, sha256: hash }), /SHA-256/);
});

test('write range: only the application region, never the storage area', () => {
  checkWriteRange(FAKE_MEMORY_MAP, 1);
  checkWriteRange(FAKE_MEMORY_MAP, MAX_APP_SIZE);
  assert.throws(() => checkWriteRange(FAKE_MEMORY_MAP, 0), /size must be/);
  assert.throws(() => checkWriteRange(FAKE_MEMORY_MAP, MAX_APP_SIZE + 1), /size must be/);
  // Sectors so large that the one covering the file reaches into the storage area.
  const huge = { segments: [{ start: 0x90000000, end: 0x90800000, sectorSize: 0x800000, writable: true, erasable: true }] };
  assert.throws(() => checkWriteRange(huge, 1), /preset and settings storage/);
  const readOnly = { segments: [{ start: 0x90000000, end: STORAGE_BASE, sectorSize: 4096, writable: false, erasable: false }] };
  assert.throws(() => checkWriteRange(readOnly, 1), /not writable/);
  const short = { segments: [{ start: 0x90000000, end: APP_ADDRESS + 4096, sectorSize: 4096, writable: true, erasable: true }] };
  assert.throws(() => checkWriteRange(short, 8192), /outside the pedal's memory map/);
  const internalOnly = { segments: [{ start: 0x08000000, end: 0x08020000, sectorSize: 0x20000, writable: true, erasable: true }] };
  assert.throws(() => checkWriteRange(internalOnly, 1), /outside/);
});

test('the update interface must cover the application region', () => {
  const internal = { name: '@Internal Flash /0x08000000/1*128Kg', map: { segments: [{ start: 0x08000000, end: 0x08020000 }] }, item: 'a' };
  const external = { name: '@Flash /0x90000000/2048*4Kg', map: FAKE_MEMORY_MAP, item: 'b' };
  assert.equal(chooseInterface([internal, external]).item, 'b');
  assert.throws(() => chooseInterface([internal, { name: null, map: null, item: 'c' }]), /no memory region at 0x90040000.*Internal Flash.*\(unnamed\)/);
});

test('webdfu reads memory descriptors that the range check then accepts or refuses', () => {
  // Load the vendored scripts as the page does (plain scripts defining globals).
  const context = vm.createContext({ navigator: {}, console });
  for (const f of ['dfu.js', 'dfuse.js']) {
    vm.runInContext(readFileSync(new URL(`../vendor/webdfu/${f}`, import.meta.url), 'utf8'), context, { filename: f });
  }
  const parse = (d) => vm.runInContext(`dfuse.parseMemoryDescriptor(${JSON.stringify(d)})`, context);
  // A made-up descriptor, not the real Daisy bootloader's.
  const map = parse('@Flash /0x90000000/1920*4Kg,128*4Kg');
  assert.equal(map.segments[0].start, 0x90000000);
  assert.equal(map.segments[0].end, STORAGE_BASE);
  assert.equal(map.segments[0].writable, true);
  checkWriteRange(map, MAX_APP_SIZE);
  const readOnly = parse('@Flash /0x90000000/2048*4Ka');
  assert.throws(() => checkWriteRange(readOnly, 1), /not writable/);
});
