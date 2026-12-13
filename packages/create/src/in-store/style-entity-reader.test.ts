/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { serializeEntityArgs } from '@ifc-lite/export';
import { expect, it, vi } from 'vitest';
import { fixture } from './material-color.oracle.js';
import { asRef, createStyleEntityReader } from './style-entity-reader.js';

it('#13360 Y4 decodes IFC5 named edits with the IFC4X3 reader schema', async () => {
  const { editor, store } = await fixture('IFC4X3', "#40=IFCROAD('0road00000000000000000',$,'Road',$,$,$,$,$,$,.NOTDEFINED.);");
  editor.setAttribute(40, 'PredefinedType', 'userdefined');
  const read = createStyleEntityReader({ ...store, schemaVersion: 'IFC5' }, editor);
  expect(read(40)?.attributes).toContain('.USERDEFINED.');
});

it('#13360 Y6 recognises STEP references without encoding long names', () => {
  const name = 'Béton'.repeat(1024);
  const encodings = vi.spyOn(String.prototype, 'codePointAt');
  try {
    const result = asRef(name);
    const calls = encodings.mock.calls.length;
    expect(result).toBeNull();
    expect(calls).toBe(0);
  } finally {
    encodings.mockRestore();
  }
  for (const value of [' #42 ', '#0042', '#42.0', '#+42', '#42e0', '#42x', '#0', '#9007199254740992']) {
    const token = serializeEntityArgs('IfcStyledItem', [value], 'IFC4');
    const id = token.startsWith('#') ? Number(token.slice(1)) : null;
    expect(asRef(value)).toBe(id !== null && Number.isSafeInteger(id) && id > 0 ? id : null);
  }
});

it('#13360 preflight keeps authored values when a Transparency edit is rejected', async () => {
  const { editor, store } = await fixture('IFC4');
  const expectedAuthored = ['#30', 0.5, { typed: { type: 'IfcNormalisedRatioMeasure', value: 0.8 } }, null, null, null, null, null, '.FLAT.'];
  const rendering = editor.addEntity('IfcSurfaceStyleRendering', expectedAuthored).expressId;
  expect(createStyleEntityReader(store, editor)(rendering)?.attributes).toEqual(expectedAuthored);
  editor.setAttribute(rendering, 'Transparency', 'n/a');
  expect(createStyleEntityReader(store, editor)(rendering)?.attributes).toEqual(expectedAuthored);
  expect(createStyleEntityReader(store, editor, 'exported')(rendering)?.attributes.slice(0, 3)).toEqual([
    30, 0.5, ['IFCNORMALISEDRATIOMEASURE', 0.8],
  ]);
});
