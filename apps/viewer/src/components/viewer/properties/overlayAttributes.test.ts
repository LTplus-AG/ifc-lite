/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The Properties panel's attribute list follows this session's edits, positional numeric ones included (#10659). */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { stepString } from '@ifc-lite/data';
import { MutablePropertyView, type NewEntity } from '@ifc-lite/mutations';
import { extractAllEntityAttributes, IfcParser } from '@ifc-lite/parser';
import { attributesFromOverlayEntity, mergeAttributeMutations } from './overlayAttributes';

const SITE = [{ name: 'Name', value: 'Site' }, { name: 'RefElevation', value: 12 }];

it('shows a positional RefElevation edit and a named edit, and leaves list values to the Raw STEP tab', () => {
  const view = new MutablePropertyView(null, 'm');
  view.setPositionalAttribute(6, 11, { real: 540 });
  view.setPositionalAttribute(6, 9, [46, 56, 52, 0]);
  view.setAttribute(6, 'Name', 'Bern');
  assert.deepEqual(mergeAttributeMutations(SITE, view, 6, 'IfcSite'), [{ name: 'Name', value: 'Bern' }, { name: 'RefElevation', value: 540 }]);
});

it('returns the attributes unchanged without a view or edits', () => {
  assert.deepEqual(mergeAttributeMutations(SITE, null, 6, 'IfcSite'), SITE);
  assert.deepEqual(mergeAttributeMutations(SITE, new MutablePropertyView(null, 'm'), 6, 'IfcSite'), SITE);
});

it('drops an attribute when a positional edit clears its slot to null or bare $', () => {
  const viewNull = new MutablePropertyView(null, 'm');
  viewNull.setPositionalAttribute(6, 2, null);
  assert.deepEqual(mergeAttributeMutations(SITE, viewNull, 6, 'IfcSite'), [{ name: 'RefElevation', value: 12 }]);

  const viewDollar = new MutablePropertyView(null, 'm');
  viewDollar.setPositionalAttribute(6, 2, '$');
  assert.deepEqual(mergeAttributeMutations(SITE, viewDollar, 6, 'IfcSite'), [{ name: 'RefElevation', value: 12 }]);
});

it('unwraps { literal } text attributes on overlay entities and omits the same non-display slots as loaded elements (#14568)', async () => {
  const ifc = [
    'ISO-10303-21;',
    "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('w.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;",
    'DATA;',
    "#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,$,$);",
    '#5=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);',
    '#50=IFCLOCALPLACEMENT($,$);',
    '#60=IFCPRODUCTDEFINITIONSHAPE($,$,());',
    "#10=IFCWALL('0Wall00000000000000010',#5,'#12','$','*',#50,#60,'.A.',.STANDARD.);",
    'ENDSEC;END-ISO-10303-21;',
  ].join('\n');
  const bytes = new TextEncoder().encode(ifc);
  const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const loadedNames = extractAllEntityAttributes(store, 10).map((a) => a.name);

  const wall: NewEntity = {
    expressId: 90,
    type: 'IfcWall',
    attributes: [
      '0Wall00000000000000090',
      '#5',
      stepString('#12'),
      stepString('$'),
      stepString('*'),
      '#50',
      '#60',
      stepString('.A.'),
      '.STANDARD.',
    ],
  };
  const attrs = attributesFromOverlayEntity(wall);
  assert.deepEqual(attrs.map((a) => a.name), ['Name', 'Description', 'ObjectType', 'Tag', 'PredefinedType']);
  assert.deepEqual(attrs.map((a) => a.name), loadedNames);
  assert.deepEqual(attrs.find((a) => a.name === 'Name'), { name: 'Name', value: '#12' });
  assert.deepEqual(attrs.find((a) => a.name === 'Description'), { name: 'Description', value: '$' });
  assert.deepEqual(attrs.find((a) => a.name === 'ObjectType'), { name: 'ObjectType', value: '*' });
  assert.deepEqual(attrs.find((a) => a.name === 'Tag'), { name: 'Tag', value: '.A.' });

  const wallType: NewEntity = {
    expressId: 91,
    type: 'IfcWallType',
    attributes: [
      '0Type00000000000000091',
      '#5',
      stepString('#12'),
      'Desc',
      'TagLike',
      ['#70'],
      ['#80'],
      stepString('.A.'),
      'ElemType',
      '.STANDARD.',
    ],
  };
  const typeNames = attributesFromOverlayEntity(wallType).map((a) => a.name);
  assert.equal(typeNames.includes('GlobalId'), false);
  assert.equal(typeNames.includes('OwnerHistory'), false);
  assert.equal(typeNames.includes('HasPropertySets'), false);
  assert.equal(typeNames.includes('RepresentationMaps'), false);
});
