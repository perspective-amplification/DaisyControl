// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  describeEffect, describeType, getChain, getSounds, getValues, listEffects, readAllPages, readBytePages, writeBytePages,
} from '../src/link/paging.js';
import { ProtocolError } from '../src/link/client.js';
import { ErrorCode, MsgType, RecordTag } from '../src/link/protocol.js';
import { PedalError } from '../src/link/client.js';
import { DEMO_CHAIN } from '../src/fake/fake-effects.js';
import { connect } from './helpers.js';

test('reads the effect list, a description and values across several pages', async () => {
  const { client, fake } = await connect({ pedal: { maxItemsPerPage: 2 } });
  await client.hello();
  const sent = () => fake.sent.length;

  let before = sent();
  const effects = await listEffects(client);
  assert.deepEqual(effects.map((e) => [e.index, e.key, e.compound, e.chain]), [
    [0, 'demo_delay', false, false], [1, 'demo_tremolo', false, false], [2, 'demo_chain', true, true],
  ]);
  assert.equal(sent() - before, 2, 'two pages for three effects');

  before = sent();
  const records = await describeEffect(client, 2);
  const nodes = records.filter((r) => r.tag === RecordTag.NODE);
  assert.deepEqual(nodes.map((n) => [n.node, n.parent, n.key]), [
    [0, 255, 'demo_chain'], [1, 0, 'demo_tremolo'], [2, 0, 'demo_parallel'], [3, 2, 'demo_delay'], [4, 2, 'demo_delay'],
  ]);
  assert.equal(sent() - before, Math.ceil(records.length / 2));

  const values = await getValues(client, 2);
  const params = records.filter((r) => r.tag === RecordTag.PARAM);
  assert.deepEqual(values.map((v) => [v.node, v.id]), params.map((p) => [p.node, p.id]), 'same order as the description');
});

test('a description larger than one message is split by size', async () => {
  const { client, fake } = await connect();
  await client.hello();
  const before = fake.sent.length;
  const records = await describeEffect(client, 2);
  assert.ok(fake.sent.length - before > 1, 'more than one page');
  assert.equal(records.length, 5 + 4 + 3 + 6 + 6, 'five nodes and their parameters');
});

/** A fake pager: returns the pages given, in order, whatever start is asked. */
function pages(...list) {
  let i = 0;
  return async () => list[i++];
}
const items = (p) => p.items;

test('paging stops on an empty page before the end', async () => {
  await assert.rejects(readAllPages(pages({ start: 0, total: 3, items: [] }), items, 'x'), ProtocolError);
});

test('paging stops if the total changes', async () => {
  const fetch = pages({ start: 0, total: 3, items: [1] }, { start: 1, total: 4, items: [2] });
  await assert.rejects(readAllPages(fetch, items, 'x'), /total changed/);
});

test('paging stops if the start is not as asked', async () => {
  const fetch = pages({ start: 0, total: 3, items: [1] }, { start: 0, total: 3, items: [1] });
  await assert.rejects(readAllPages(fetch, items, 'x'), /asked for start 1/);
});

test('paging stops if there are more items than the total', async () => {
  await assert.rejects(readAllPages(pages({ start: 0, total: 1, items: [1, 2] }), items, 'x'), /more than the total/);
});

test('paging advances by the page count, even when items were skipped', async () => {
  const fetch = pages({ start: 0, total: 3, count: 2, items: ['a'] }, { start: 2, total: 3, count: 1, items: ['c'] });
  assert.deepEqual(await readAllPages(fetch, items, 'x'), ['a', 'c']);
});

test('an empty list is one request', async () => {
  assert.deepEqual(await readAllPages(pages({ start: 0, total: 0, items: [] }), items, 'x'), []);
});

test('a page about another effect is refused', async () => {
  const { client, fake } = await connect();
  await client.hello();
  const original = fake.getValues.bind(fake);
  fake.getValues = (seq, index, start) => original(seq, index === 1 ? 0 : index, start);
  await assert.rejects(getValues(client, 1), /got effect 0/);
});

test('byte pages are joined in order', async () => {
  const fetch = pages(
    { start: 0, total: 5, count: 2, bytes: Uint8Array.of(1, 2) },
    { start: 2, total: 5, count: 3, bytes: Uint8Array.of(3, 4, 5) },
  );
  const { bytes, first } = await readBytePages(fetch, 'x');
  assert.deepEqual([...bytes], [1, 2, 3, 4, 5]);
  assert.equal(first.start, 0);
});

test('reads a chain record across several pages', async () => {
  const { client, fake } = await connect({ pedal: { maxBytesPerPage: 40 } });
  await client.hello();
  const before = fake.sent.length;
  const chain = await getChain(client, 2);
  assert.ok(fake.sent.length - before > 3);
  assert.deepEqual(chain, { ...DEMO_CHAIN, fixed: chain.fixed, controls: chain.controls, mappings: chain.mappings });
  assert.equal(chain.controls.length, 4);
  assert.equal(chain.mappings.length, 7);
  assert.deepEqual(chain.starts, [{ node: 4, id: 6, value: 4 }]);
});

test('the sound list is read again from the start if it changes while being read', async () => {
  const { client, fake } = await connect({ pedal: { maxBytesPerPage: 16 } });
  await client.hello();
  let pagesRead = 0;
  const original = client.getSoundsPage.bind(client);
  client.getSoundsPage = async (start) => {
    if (++pagesRead === 2) {
      fake.sounds[0].name = 'Changed'; // as if saved on the pedal
      fake.listVersion++;
    }
    return original(start);
  };
  const list = await getSounds(client);
  assert.equal(list.sounds[0].name, 'Changed');
  assert.equal(list.listVersion, fake.listVersion);
});

test('a sound list that keeps changing is given up after three attempts', async () => {
  const { client, fake } = await connect({ pedal: { maxBytesPerPage: 16 } });
  await client.hello();
  const original = client.getSoundsPage.bind(client);
  let calls = 0;
  client.getSoundsPage = async (start) => {
    if (start > 0) fake.listVersion++;
    calls++;
    return original(start);
  };
  await assert.rejects(getSounds(client), /changed while it was read/);
  assert.equal(calls, 6, 'two pages a time, three times');
});

test('writeBytePages sends the record in order, the last page marked', async () => {
  const sentPages = [];
  const progress = [];
  await writeBytePages(
    async (start, total, bytes, last) => { sentPages.push([start, total, [...bytes], last]); },
    Uint8Array.of(1, 2, 3, 4, 5),
    2,
    (sent, total) => progress.push([sent, total]),
  );
  assert.deepEqual(sentPages, [[0, 5, [1, 2], false], [2, 5, [3, 4], false], [4, 5, [5], true]]);
  assert.deepEqual(progress, [[2, 5], [4, 5], [5, 5]]);
  await assert.rejects(writeBytePages(async () => {}, new Uint8Array(0), 2), RangeError);
});

test('describes every effect type by key, whatever the configuration lists', async () => {
  const { client, fake } = await connect({
    pedal: { maxItemsPerPage: 2, configuration: { format: 1, name: 'Small', chains: [{ kind: 'effect', key: 'demo_tremolo' }],
      sounds: [{ chain: 'demo_tremolo', name: '', flags: 0, schemaVersion: 2, values: [] }] } },
  });
  await client.hello();
  assert.deepEqual(fake.instances.map((i) => i.key), ['demo_tremolo'], 'the delay is not in the effect list');
  const before = fake.sent.length;
  const records = await describeType(client, 'demo_delay');
  const delay = records.find((r) => r.tag === RecordTag.NODE);
  assert.deepEqual([delay.node, delay.parent, delay.key], [0, 255, 'demo_delay']);
  const params = records.filter((r) => r.tag === RecordTag.PARAM);
  assert.ok(params.length >= 6);
  assert.ok(params.every((p) => p.node === 0 && !p.derived && p.value === p.defaultValue), 'node 0, at defaults, none derived');
  assert.equal(fake.sent.length - before, Math.ceil(records.length / 2), 'paged');
  assert.ok(fake.sent.slice(before).every((m) => m.type === MsgType.TYPE_DESCRIPTION));
});

test('an unknown key, a chain’s key or a start past the end is refused', async () => {
  const { client } = await connect();
  await client.hello();
  for (const key of ['demo_fuzz', 'demo_chain', 'x'.repeat(16)]) {
    await assert.rejects(describeType(client, key), (e) => e instanceof PedalError && e.code === ErrorCode.BAD_PAYLOAD, key);
  }
  await assert.rejects(client.describeTypePage('demo_delay', 999), (e) => e instanceof PedalError && e.code === ErrorCode.BAD_PAYLOAD);
});
