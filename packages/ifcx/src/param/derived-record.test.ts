/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkDerivedRecord, checkPorts } from './derived-record.js';

interface PortsVector {
  name: string;
  record: Record<string, unknown>;
  expect?: { code: string; pointer: string };
}

const { portsDigest: vectors } = JSON.parse(
  readFileSync(new URL('../../../../tests/vectors/ifcx-param/ports.json', import.meta.url), 'utf8'),
) as { portsDigest: PortsVector[] };

for (const { name, record, expect } of vectors) {
  it(`ifcx-param portsDigest: ${name}`, () => assert.deepEqual(checkPorts(record), expect));
}

it('ports no digest can be written for fail as a digest', () => {
  assert.equal(checkPorts({}), undefined);
  const frame = { origin: [0, 0, 0], axis: [0, 0, 1], refDirection: [1, 0, 0] };
  const ports = { '\ud800': { domain: 'CABLE', flow: 'SINK', frame } };
  assert.deepEqual(checkPorts({ ports, portsDigest: 'sha256-' }), { code: 'portDigest', pointer: '/portsDigest' });
});

const digest = `sha256-${'0'.repeat(64)}`;
const record = {
  inputsHash: digest, sourceHash: digest, outputDigest: { Body: digest }, evaluator: 'ifcx-param@0.5.0',
  language: 'ifcx-param/1.0', dependencies: { definition: digest, uses: {}, packages: { 'example.org/a@1.0.0': digest } },
};

it('a derived record holds only the members of its role, each with its kind of value', () => {
  const faultOf = (change: Record<string, unknown>) => checkDerivedRecord({ ...record, ...change })?.pointer;
  assert.equal(checkDerivedRecord({}), undefined, 'a missing member is no fault here');
  for (const good of [
    {}, { evaluator: 'a.b@1.0.0-rc.1+build.5' }, { context: { handedness: 'mirrored' } }, { context: { 'example.org/x': {} } },
    { outputDigest: {} },
    { dependencies: { ...record.dependencies, meshes: [digest] } },
    // `checkPorts` reports these.
    { ports: 1, portsDigest: 1 },
  ]) assert.equal(faultOf(good), undefined, JSON.stringify(good));
  for (const [bad, pointer] of [
    [{ evaluator: 'fixture' }, '/evaluator'], [{ evaluator: 'fixture@1.0' }, '/evaluator'], [{ evaluator: 'fixture@01.0.0' }, '/evaluator'],
    [{ inputsHash: 'sha256-0' }, '/inputsHash'], [{ sourceHash: null }, '/sourceHash'],
    [{ dependencies: { definition: digest, uses: {} } }, '/dependencies'],
    [{ dependencies: { ...record.dependencies, meshes: [] } }, '/dependencies'],
    [{ dependencies: { ...record.dependencies, meshes: [digest, digest] } }, '/dependencies'],
    [{ outputDigest: { 'a/b': digest } }, '/outputDigest'], [{ outputDigest: [digest] }, '/outputDigest'],
    [{ context: {} }, '/context'], [{ context: { handedness: 'left' } }, '/context'], [{ context: { x: 1 } }, '/context'],
    // ifcx-param has the key in its core schema, but no 1.0 record holds it.
    [{ bakeProfileDigest: digest }, '/bakeProfileDigest'],
    // Members of release 1.1.
    [{ baseKnown: false }, '/baseKnown'], [{ cuts: [] }, '/cuts'], [{ outputs: {} }, '/outputs'],
    [{ tolerance: 0.001 }, '/tolerance'], [{ 'a/b~c': 1 }, '/a~1b~0c'], [{ constructor: {} }, '/constructor'],
    [{ zzz: 1, context: {} }, '/context'],
  ] as [Record<string, unknown>, string][]) assert.equal(faultOf(bad), pointer, JSON.stringify(bad));
});
