/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_INFLUX_CONFIG, influxSelection } from './config';
import { parseLocalRange } from './range';

const config = { ...DEFAULT_INFLUX_CONFIG, url: 'https://influx.example.com', org: 'o', bucket: 'b', measurement: 'm', field: 'f' };

test('#11990 blank range keeps the last-hour, 10,000-sample selection', () => {
  const result = parseLocalRange('', '');
  assert.deepEqual(result, { range: {} });
  const selection = influxSelection(config, 'range' in result ? result.range : {});
  assert.equal(selection.minutes, 60);
  assert.equal(selection.maxSamples, 10000);
  assert.equal(selection.start, undefined);
});

test('#11990 a range replaces the lookback and keeps the sample bound', () => {
  const result = parseLocalRange('2026-01-01T10:00', '2026-01-01T12:00');
  assert.ok('range' in result);
  const selection = influxSelection(config, result.range);
  assert.equal(selection.minutes, undefined);
  assert.equal(selection.maxSamples, 10000);
  assert.equal(new Date(selection.end!).getTime() - new Date(selection.start!).getTime(), 2 * 3600_000);
});

test('#11990 start without end runs until now; empty, reversed and end-only ranges are refused', () => {
  assert.ok('range' in parseLocalRange('2026-01-01T10:00', ''));
  assert.deepEqual(parseLocalRange('2026-01-01T10:00', '2026-01-01T10:00'), { error: 'influx.error.rangeEmpty' });
  assert.deepEqual(parseLocalRange('2026-01-02T10:00', '2026-01-01T10:00'), { error: 'influx.error.rangeEmpty' });
  assert.deepEqual(parseLocalRange('', '2026-01-01T10:00'), { error: 'influx.error.range' });
  assert.deepEqual(parseLocalRange('garbage', ''), { error: 'influx.error.range' });
});

test('#11990 a future start with no end is empty, and an unparseable native entry is not a blank', () => {
  assert.deepEqual(parseLocalRange('2999-01-01T10:00', ''), { error: 'influx.error.rangeEmpty' });
  assert.ok('range' in parseLocalRange('2999-01-01T10:00', '2999-01-02T10:00'));
  assert.deepEqual(parseLocalRange('', '', { start: true }), { error: 'influx.error.range' });
  assert.deepEqual(parseLocalRange('2026-01-01T10:00', '', { end: true }), { error: 'influx.error.range' });
});

test('#11990 an explicit empty start reaches the validator instead of becoming the default', () => {
  const selection = influxSelection(config, { start: '' });
  assert.equal(selection.start, '');
  assert.equal(selection.minutes, undefined);
});

test('#11990 years the query refuses show the range error, not a connection error', () => {
  assert.deepEqual(parseLocalRange('0999-12-31T10:00', ''), { error: 'influx.error.range' });
  assert.deepEqual(parseLocalRange('2026-01-01T10:00', '+010000-06-01T00:00'), { error: 'influx.error.range' });
  assert.ok('range' in parseLocalRange('1000-01-02T10:00', '1000-01-03T10:00'));
});
