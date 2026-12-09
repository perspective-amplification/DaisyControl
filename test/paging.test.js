// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeEffect, getValues, listEffects, readAllPages } from '../src/link/paging.js';
import { ProtocolError } from '../src/link/client.js';
import { RecordTag } from '../src/link/protocol.js';
import { connect } from './helpers.js';

test('reads the effect list, a description and values across several pages', async () => {
  const { client, fake } = await connect({ pedal: { maxItemsPerPage: 2 } });
  await client.hello();
  const sent = () => fake.sent.length;

  let before = sent();
  const effects = await listEffects(client);
  assert.deepEqual(effects.map((e) => [e.index, e.key, e.compound]), [
    [0, 'demo_delay', false], [1, 'demo_tremolo', false], [2, 'demo_chain', true],
  ]);
  assert.equal(sent() - before, 2, 'two pages for three effects');

  before = sent();
  const records = await describeEffect(client, 2);
  const nodes = records.filter((r) => r.tag === RecordTag.NODE);
  assert.deepEqual(nodes.map((n) => [n.node, n.parent, n.key]), [
    [0, 255, 'demo_chain'], [1, 0, 'demo_tremolo'], [2, 0, 'demo_split'], [3, 2, 'demo_delay'], [4, 2, 'demo_delay'],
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
  assert.equal(records.length, 23);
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
