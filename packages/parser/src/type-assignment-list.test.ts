/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
// #14448: the parser links `(#10),(#20)` to type #20, but reading the same row through
// an edit view accepted only a bare `#20`, so the type disappeared without an edit.
import { expect, it } from 'vitest';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser, extractTypePropertiesOnDemand, extractTypeQuantitiesOnDemand } from './index.js';
import { readCurrentTypeQuantities } from './current-type-quantities.js';

const guid = (id: number) => String(id).padStart(22, '0');
const row = (id: number, members: string, target: string) =>
  `#${id}=IFCRELDEFINESBYTYPE('${guid(id)}',$,$,$,${members},${target});`;
const wallType = (id: number) => `#${id}=IFCWALLTYPE('${guid(id)}',$,'T${id}',$,$,(#${id + 100},#${id + 200}),$,$,$,.NOTDEFINED.);
#${id + 100}=IFCPROPERTYSET('${guid(id + 100)}',$,'P',$,(#5));
#${id + 200}=IFCELEMENTQUANTITY('${guid(id + 200)}',$,'Q${id}',$,$,(#6));`;

async function open(...rows: string[]) {
  const text = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#5=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#6=IFCQUANTITYLENGTH('Width',$,$,0.2,$);
#10=IFCWALL('${guid(10)}',$,'W',$,$,$,$,$,.NOTDEFINED.);
#11=IFCWALL('${guid(11)}',$,'Other',$,$,$,$,$,.NOTDEFINED.);
${[20, 21].map(wallType).join('\n')}
${rows.join('\n')}
ENDSEC;END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  const quantitySet = () => {
    const read = readCurrentTypeQuantities(store, 10, view);
    return read.status === 'available' ? read.value?.quantities.map(set => set.name) : read.reason;
  };
  return {
    editor, quantitySet,
    typeOf: () => extractTypePropertiesOnDemand(store, 10, view)?.typeId ?? null,
    withoutView: {
      type: extractTypePropertiesOnDemand(store, 10)?.typeId ?? null,
      quantities: extractTypeQuantitiesOnDemand(store, 10)?.quantities.map(set => set.name),
    },
  };
}

const second = row(41, '(#10)', '#21');
it.each([
  ['alone', [row(40, '(#10)', '(#20)')]],
  ['before a row with another type', [row(40, '(#10)', '(#20)'), second]],
  ['with spaces and a comment in the list', [row(40, '(#10)', '( /* type */ #20 )'), second]],
])('gives a wall the type its row lists, with and without an edit view: %s', async (_name, rows) => {
  const { editor, typeOf, quantitySet, withoutView } = await open(...rows);
  expect(withoutView).toEqual({ type: 20, quantities: ['Q20'] });
  expect([typeOf(), quantitySet()]).toEqual([20, ['Q20']]);
  editor.setAttribute(11, 'Name', 'Renamed');
  expect([typeOf(), quantitySet()]).toEqual([20, ['Q20']]);
  editor.setAttribute(40, 'Name', 'Renamed row');
  expect([typeOf(), quantitySet()]).toEqual([20, ['Q20']]);
});

it('keeps the listed type when another row makes the quantities unreadable', async () => {
  const { typeOf, withoutView } = await open(row(40, '(#10)', '(#20)'), row(42, '(#11)', '$'));
  expect(withoutView.type).toBe(20);
  expect(typeOf()).toBe(20);
});

it.each([
  ['two types', '(#20,#21)'],
  ['a nested list', '((#20))'],
  ['an empty list', '()'],
  ['a number', '(20)'],
  ['a string', `('#20')`],
  ['a typed value', '(IFCINTEGER(20))'],
  ['a string outside a list', `'#20'`],
])('takes no type from a row that lists %s, as without an edit view', async (_name, target) => {
  const { editor, typeOf, quantitySet, withoutView } = await open(row(40, '(#10)', target));
  expect(withoutView).toEqual({ type: null, quantities: undefined });
  expect(typeOf()).toBeNull();
  editor.setAttribute(11, 'Name', 'Renamed');
  expect(typeOf()).toBeNull();
  expect(quantitySet()).not.toEqual(['Q20']);
});

it('follows an edit to the row, including a type written as a list', async () => {
  const { editor, typeOf, quantitySet } = await open(row(40, '(#10)', '(#20)'));
  editor.setPositionalAttribute(40, 5, ['#21']);
  expect([typeOf(), quantitySet()]).toEqual([21, ['Q21']]);
  editor.setPositionalAttribute(40, 5, '#20');
  expect([typeOf(), quantitySet()]).toEqual([20, ['Q20']]);
  editor.setPositionalAttribute(40, 5, null);
  expect(typeOf()).toBeNull();
});

it.each([
  ['a list with quoted text', [{ literal: '#20' }]],
  ['quoted text', { literal: '#20' }],
  ['a list with a number', [21]],
  ['a list with two types', ['#20', '#21']],
])('takes no type from a row edited to %s', async (_name, target) => {
  const { editor, typeOf, quantitySet } = await open(row(40, '(#10)', '#20'));
  expect([typeOf(), quantitySet()]).toEqual([20, ['Q20']]);
  editor.setPositionalAttribute(40, 5, target);
  expect(typeOf()).toBeNull();
  expect(quantitySet()).not.toEqual(['Q20']);
});

it.each(['(20)', `('#20')`])('takes no type from a renamed row that lists %s', async target => {
  const { editor, typeOf, quantitySet } = await open(row(40, '(#10)', target));
  editor.setAttribute(40, 'Name', 'Renamed row');
  expect(typeOf()).toBeNull();
  expect(quantitySet()).not.toEqual(['Q20']);
});

it('gives an element added to the row its listed type', async () => {
  const { editor, typeOf, quantitySet, withoutView } = await open(row(40, '(#11)', '(#20)'));
  expect(withoutView.type).toBeNull();
  editor.setPositionalAttribute(40, 4, ['#11', '#10']);
  expect([typeOf(), quantitySet()]).toEqual([20, ['Q20']]);
});

it.each([
  ['the type', '#20', 20],
  ['the type in a list', ['#20'], 20],
  ['quoted text', { literal: '#20' }, null],
  ['a number in a list', [20], null],
  ['the type with spaces', ' #20 ', 20],
  ['the type with spaces in a list', [' #20 '], 20],
  ['the type with a leading zero', '#020', 20],
  ['the type with a leading zero in a list', ['#020'], 20],
])('reads an added row that names %s', async (_name, target, type) => {
  const { editor, typeOf } = await open();
  editor.addEntity('IfcRelDefinesByType', [guid(40), null, null, null, ['#10'], target]);
  expect(typeOf()).toBe(type);
});

it.each([' #10 ', '#010'])('reads an added row that names its element as "%s"', async member => {
  const { editor, typeOf } = await open();
  editor.addEntity('IfcRelDefinesByType', [guid(40), null, null, null, [member], '#20']);
  expect(typeOf()).toBe(20);
});
