/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useViewerStore } from '@/store';
import { getEffectiveGeoreference } from '@/lib/geo/effective-georef';
import { model, seed, viewerHost } from '@/test/agent-tools-fixture';
import { georefCheckFixture } from '@/test/georef-check-fixture';
import { model as ifcModel, parse } from '@/test/georef-roundtrip-fixture';
import { operationArtifacts } from './artifacts';
import { placementOperations } from './authoring-placement';
import type { OperationExecutionContext } from './contract';
import { checkGeorefEditFields } from './georef-edit-fields';

const effective = {
  mapConversion: { id: 5, sourceCRS: 6, targetCRS: 7, eastings: 100, northings: 0, orthogonalHeight: 4 },
  projectedCRS: { id: 7, name: 'EPSG:2056' },
};

const georefEditOp = placementOperations.find(op => op.id === 'georeference.edit');
assert.ok(georefEditOp, 'georeference.edit operation must be registered in placementOperations');

test('#13379: georeference edit admission accepts a null old value and keeps it required', () => {
  const input = { entity: 'projectedCRS', fields: [{ field: 'description', value: 'Swiss grid', oldValue: null }] };
  assert.doesNotThrow(() => georefEditOp.validate(input));
  assert.throws(() => georefEditOp.validate({ ...input, fields: [{ field: 'description', value: 'Swiss grid' }] }));
  assert.throws(() => georefEditOp.validate({ ...input, fields: [{ ...input.fields[0], value: null }] }));
});

test('#13379: georeference edit admission preserves number and string value limits', () => {
  const field = { field: 'description', value: 'v'.repeat(2000), oldValue: 'o'.repeat(2000) };
  const projectedCRS = { entity: 'projectedCRS', fields: [field] };
  assert.doesNotThrow(() => georefEditOp.validate(projectedCRS));
  assert.throws(() => georefEditOp.validate({ ...projectedCRS, fields: [{ ...field, value: `${field.value}v` }] }));
  assert.throws(() => georefEditOp.validate({ ...projectedCRS, fields: [{ ...field, oldValue: `${field.oldValue}o` }] }));
  assert.doesNotThrow(() => georefEditOp.validate({ entity: 'mapConversion', fields: [{ field: 'eastings', value: 100, oldValue: 0 }] }));
});

test('#13379: georeference edits reject non-finite expected numeric values before checking staleness', () => {
  assert.deepEqual(checkGeorefEditFields({ entity: 'mapConversion', fields: [
    { field: 'eastings', value: 150, oldValue: Number.NaN },
  ] }, effective), { kind: 'invalid', message: 'Invalid georeference numeric value.' });
  assert.deepEqual(checkGeorefEditFields({ entity: 'mapConversion', fields: [
    { field: 'eastings', value: 150, oldValue: Number.POSITIVE_INFINITY },
  ] }, effective), { kind: 'invalid', message: 'Invalid georeference numeric value.' });
});

test('#13379: georeference edits match zero, text and absent fields against their own native entity', () => {
  assert.equal(checkGeorefEditFields({ entity: 'mapConversion', fields: [
    { field: 'northings', value: 50, oldValue: 0 },
    { field: 'scale', value: 1, oldValue: null },
  ] }, effective), null);
  assert.equal(checkGeorefEditFields({ entity: 'projectedCRS', fields: [
    { field: 'name', value: 'EPSG:21781', oldValue: 'EPSG:2056' },
    { field: 'description', value: 'Swiss grid', oldValue: null },
  ] }, effective), null);
});

test('#13379: a stale native field is refused after every edit has been validated', () => {
  const staleEdit = { field: 'eastings', value: 150, oldValue: 99 };
  assert.deepEqual(checkGeorefEditFields({ entity: 'mapConversion', fields: [staleEdit] }, effective),
    { kind: 'stale', message: 'The georeference value changed.' });
  assert.deepEqual(checkGeorefEditFields({ entity: 'mapConversion', fields: [
    staleEdit, { field: 'scale', value: 0, oldValue: null },
  ] }, effective), { kind: 'invalid', message: 'Invalid georeference numeric value.' });
});

test('#13379: georeference edits reject fields outside their entity and incorrectly typed values', () => {
  assert.deepEqual(checkGeorefEditFields({ entity: 'mapConversion', fields: [
    { field: 'name', value: 1, oldValue: null },
  ] }, effective), { kind: 'invalid', message: 'Unsupported native georeference field.' });
  assert.deepEqual(checkGeorefEditFields({ entity: 'projectedCRS', fields: [
    { field: 'name', value: 'EPSG:21781', oldValue: 2056 },
  ] }, effective), { kind: 'invalid', message: 'Wrong georeference field value type.' });
});

test('#13379: georeference.edit writes every field of a batch and refuses a stale batch without writing', async t => {
  const initial = useViewerStore.getState();
  t.after(() => useViewerStore.setState(initial));
  const store = await georefCheckFixture('clean-lv95-mm');
  seed([model('m', store)]);
  useViewerStore.setState({ georefMutations: new Map() });

  const host = viewerHost();
  const target = host.models().find(candidate => candidate.id === 'm');
  assert.ok(target);
  let commits = 0;
  const commit = <T,>(write: () => T): T => { commits += 1; return write(); };
  const context: OperationExecutionContext = {
    host, model: { ...target, store }, commit, commitAsync: async write => write(), ownGeometry: async work => work(),
    retain: () => {}, artifacts: operationArtifacts(host, commit), canEdit: () => true,
  };
  const current = () => getEffectiveGeoreference(store, undefined, useViewerStore.getState().georefMutations.get('m'));

  const before = current();
  assert.ok(before?.projectedCRS);
  assert.equal(before.projectedCRS.geodeticDatum, 'CH1903+');
  assert.equal(before.projectedCRS.mapZone ?? null, null);
  await georefEditOp.execute({ entity: 'projectedCRS', fields: [
    { field: 'geodeticDatum', value: 'CH1903', oldValue: 'CH1903+' },
    { field: 'mapZone', value: 'LV95', oldValue: null },
  ] }, context);
  const after = current();
  assert.deepEqual(after?.projectedCRS, { ...before.projectedCRS, geodeticDatum: 'CH1903', mapZone: 'LV95' });
  assert.deepEqual(after?.mapConversion, before.mapConversion);
  assert.equal(commits, 1);

  // The first edit is current and the second is stale, so nothing from the batch may land.
  const { georefMutations, undoStacks } = useViewerStore.getState();
  await assert.rejects(georefEditOp.execute({ entity: 'projectedCRS', fields: [
    { field: 'geodeticDatum', value: 'CH1903+', oldValue: 'CH1903' },
    { field: 'mapZone', value: 'LV03', oldValue: null },
  ] }, context), { code: 'STATE_CHANGED', message: 'The georeference value changed.' });
  assert.equal(commits, 1);
  assert.equal(useViewerStore.getState().georefMutations, georefMutations);
  assert.equal(useViewerStore.getState().undoStacks, undoStacks);
  assert.deepEqual(current(), after);
});

test('georeference.edit refuses a CRS edit on an IfcGeographicCRS, which no export could write, and still moves the position', async t => {
  const initial = useViewerStore.getState();
  t.after(() => useViewerStore.setState(initial));
  const store = await parse(ifcModel({ schema: 'IFC4X3_ADD2', georef: `#70=IFCGEOGRAPHICCRS('EPSG:4326','WGS 84','WGS84',$,$,$);
#72=IFCMAPCONVERSION(#20,#70,8.54,47.37,400.,1.,0.,1.);` }));
  seed([model('m', store)]);
  useViewerStore.setState({ georefMutations: new Map() });
  const host = viewerHost();
  const target = host.models().find(candidate => candidate.id === 'm');
  assert.ok(target);
  const commit = <T,>(write: () => T): T => write();
  const context: OperationExecutionContext = {
    host, model: { ...target, store }, commit, commitAsync: async write => write(), ownGeometry: async work => work(),
    retain: () => {}, artifacts: operationArtifacts(host, commit), canEdit: () => true,
  };
  await assert.rejects(georefEditOp.execute({ entity: 'projectedCRS', fields: [
    { field: 'verticalDatum', value: 'EPSG:5728', oldValue: null },
  ] }, context), /IfcGeographicCRS/);
  assert.equal(useViewerStore.getState().georefMutations.size, 0);
  await georefEditOp.execute({ entity: 'mapConversion', fields: [{ field: 'eastings', value: 8.55, oldValue: 8.54 }] }, context);
  assert.deepEqual(useViewerStore.getState().georefMutations.get('m'), { mapConversion: { eastings: 8.55 } });
});
