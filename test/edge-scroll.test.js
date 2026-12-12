// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 Oliver Gardiner

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EDGE_MAX_STEP, EDGE_ZONE, edgeStep } from '../src/ui/edge-scroll.js';

test('a drag near the top or bottom edge scrolls, faster nearer the edge', () => {
  const h = 1000;
  assert.equal(edgeStep(500, h), 0);
  assert.equal(edgeStep(EDGE_ZONE, h), 0);
  assert.equal(edgeStep(h - EDGE_ZONE, h), 0);
  assert.equal(edgeStep(0, h), -EDGE_MAX_STEP);
  assert.equal(edgeStep(h, h), EDGE_MAX_STEP);
  assert.equal(edgeStep(-40, h), -EDGE_MAX_STEP, 'past the edge is the fastest, no faster');
  assert.ok(edgeStep(EDGE_ZONE / 2, h) < 0 && edgeStep(EDGE_ZONE / 2, h) > -EDGE_MAX_STEP);
  assert.equal(edgeStep(10, 100), 0, 'no scrolling in a viewport too short for both zones');
});
