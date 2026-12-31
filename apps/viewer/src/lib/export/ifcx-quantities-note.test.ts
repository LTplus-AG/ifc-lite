/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14955: the message after an IFCX export names the quantities the file lacks. */

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { QuantityType } from '@ifc-lite/data';
import { Ifc5Exporter, type Ifc5LeftOutQuantity } from '@ifc-lite/export';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { buildIfcxDataStore, parseIfcx } from '@ifc-lite/parser';
import { registerLocale, setLocale, type Catalogue } from '@/i18n';
import { ifcxElementNotes, propertyNotes, quantityNotes } from './changed-model-export.js';

const left = (quantityName: string, reason: Ifc5LeftOutQuantity['reason']): Ifc5LeftOutQuantity => ({ entityId: 1, setName: 'Qto', quantityName, reason });

describe('quantities an IFCX file lacks (#14955)', () => {
  after(() => setLocale('en'));

  it('nothing is missing: no note', () => assert.deepEqual(quantityNotes([]), []));

  it('reports a negative edit once without saying the source quantity is absent (#14820)', () => {
    const warning = "Element #1, set 'Qto': Quantity 'Length': -2 is negative, and IfcQuantityLength must be at least 0";
    assert.deepEqual(quantityNotes([{ ...left('Length', 'not-writable'), warning }]), [warning]);
  });

  it('names each quantity once, and the option that includes them', async () => {
    const rows = [left('GrossVolume', 'no-official-name'), left('GrossVolume', 'no-official-name'), left('Length', 'unknown-unit')];
    setLocale('en');
    assert.deepEqual(quantityNotes(rows), [
      '2 quantities left out because IFC5 has no official names for them (GrossVolume). Turn off “Only Known IFC5 Properties” to include them',
      '1 quantity could not be written (Length): the unit is not known',
    ]);
    for (const locale of ['de', 'fr', 'it', 'ru'] as const) {
      const { default: notices, ...named } = await import(`@/i18n/locales/${locale}/notices`) as { default?: Catalogue } & Record<string, Catalogue>;
      registerLocale(locale, notices ?? Object.values(named)[0]);
      setLocale(locale);
      const note = quantityNotes(rows).join(' ');
      assert.match(note, /2 .*GrossVolume.*1.*Length/, locale);
      assert.doesNotMatch(note, /[{}]|quantities/, locale);
      const gap = { entityId: 1, setName: 'Pset', propertyName: 'Gap', reason: 'unknown-unit' } as const;
      assert.match(propertyNotes([gap, gap]).join(' '), /2 .*\(Gap\)/, locale);
      assert.doesNotMatch(propertyNotes([gap, gap]).join(' '), /[{}]|properties/, locale);
    }
  });

  it('gives the reason of each quantity, one sentence for each reason (#15039)', async () => {
    const reasons = ['not-writable', 'unreadable', 'grouped', 'name-taken', 'unknown-unit'] as const;
    const rows = reasons.map((reason, i) => left(`Q${i}`, reason));
    setLocale('en');
    assert.deepEqual(quantityNotes(rows), [
      '1 quantity could not be written (Q4): the unit is not known',
      '1 quantity could not be written (Q3): another value has the same name',
      '1 quantity could not be written (Q2): this is a group of quantities, which IFCX has no form for',
      '1 quantity could not be written (Q1): the model has no readable value for it',
      '1 quantity could not be written (Q0): IFCX cannot store the name or the value',
    ]);
    const english = new Set(quantityNotes(rows).map((note) => note.split('): ')[1]));
    for (const locale of ['de', 'fr', 'it', 'ru'] as const) {
      const { default: notices, ...named } = await import(`@/i18n/locales/${locale}/notices`) as { default?: Catalogue } & Record<string, Catalogue>;
      registerLocale(locale, notices ?? Object.values(named)[0]);
      setLocale(locale);
      const own = quantityNotes(rows).map((note) => note.split('): ')[1]);
      assert.equal(new Set(own).size, 5, locale);
      assert.ok(own.every((reason) => reason && !english.has(reason)), locale);
    }
  });

  it('names at most five', async () => {
    setLocale('en');
    assert.deepEqual(quantityNotes('ABCDEFG'.split('').map((name) => left(name, 'name-taken'))), ['7 quantities could not be written (A, B, C, D, E, …): another value has the same name']);
  });

  it('is part of the notes of the export dialog and of "Export modified IFC", from what the exporter left out', async () => {
    const buffer = new TextEncoder().encode(JSON.stringify({ header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' }, imports: [], schemas: {},
      data: [{ path: 'w', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' } } }] })).buffer as ArrayBuffer;
    const store = buildIfcxDataStore(await parseIfcx(buffer), buffer);
    const view = new MutablePropertyView(store.properties, 'm');
    view.createQuantitySet(store.entities.expressId[0], 'Mine', [{ name: 'Bricks', value: 3, quantityType: QuantityType.Count }]);
    setLocale('en');
    const { stats } = new Ifc5Exporter(store, null, view).export({ onlyTreeEntities: false });
    for (const changesOnly of [false, true]) assert.match(ifcxElementNotes(stats, changesOnly).join(' '), /1 quantity left out .*\(Bricks\)/);
  });
});
