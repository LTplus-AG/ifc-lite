/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placementOperations } from './authoring-placement';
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
