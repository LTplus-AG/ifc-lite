/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { serializeEntityArgs } from '@ifc-lite/export';
import { expect, it, vi } from 'vitest';
import { fixture } from './material-color.oracle.js';
import { asRef, createStyleEntityReader, indexExistingStyles } from './style-entity-reader.js';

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

it('#13360 code review round 5 finding 2 falls back to metadata resolution when non-rendering created entity overrides do not scan', async () => {
  const { editor, store } = await fixture('IFC4');
  const styledItem = editor.addEntity('IfcStyledItem', ['#10', ['#27'], '.0.']).expressId;
  editor.setAttribute(styledItem, 'Transparency', '0.5');
  const authored = createStyleEntityReader(store, editor);
  expect(authored(styledItem)?.attributes[0]).toBe('#10');
  expect(indexExistingStyles(store, editor, authored).get(10)).toBe(styledItem);

  const shading = editor.addEntity('IfcSurfaceStyleShading', ['#30', 0.7, '.0.']).expressId;
  editor.setAttribute(shading, 'Transparency', '0.4');
  expect(authored(shading)?.attributes[1]).toBe(0.4);
  expect(createStyleEntityReader(store, editor, 'exported')(shading)?.attributes[1]).toBe(0.4);

  const valid = editor.addEntity('IfcSurfaceStyleRendering', ['#30', 0.5, 1, null, null, null, null, null, '.FLAT.']).expressId;
  editor.setAttribute(valid, 'Transparency', 'n/a');
  expect(authored(valid)?.attributes[1]).toBe(0.5);
  expect(createStyleEntityReader(store, editor, 'exported')(valid)?.attributes.slice(0, 3)).toEqual([
    30, 0.5, ['IFCNORMALISEDRATIOMEASURE', 1],
  ]);
});

it('#13360 code review round 6 finding 3 refuses unwritable renderings and non-scan errors while keeping non-rendering scan fallback', async () => {
  const { editor, store } = await fixture('IFC4');
  const rendering = editor.addEntity('IfcSurfaceStyleRendering', ['#30', 0.7, 1, '.0.']).expressId;
  editor.setAttribute(rendering, 'Transparency', '0.4');
  expect(() => createStyleEntityReader(store, editor, 'exported')(rendering)).toThrow(/invalid STEP argument list/);

  const scanFailItem = editor.addEntity('IfcStyledItem', ['#10', ['#27'], '.0.']).expressId;
  editor.setAttribute(scanFailItem, 'Transparency', '0.5');
  const authored = createStyleEntityReader(store, editor);
  expect(authored(scanFailItem)?.attributes[0]).toBe('#10');
  expect(indexExistingStyles(store, editor, authored).get(10)).toBe(scanFailItem);

  const badItem = editor.addEntity('IfcStyledItem', ['#10', ['#27'], [Number.NaN]]).expressId;
  editor.setAttribute(badItem, 'Transparency', '0.5');
  expect(() => authored(badItem)).toThrow(/Cannot write NaN/);
});

it('#13360 code review round 7 finding 3 keeps authored metadata fallback for unscannable renderings', async () => {
  const { editor, store } = await fixture('IFC4');
  const rendering = editor.addEntity('IfcSurfaceStyleRendering', ['#30', 0.7, 1, '.0.']).expressId;
  editor.setAttribute(rendering, 'Transparency', '0.4');
  expect(() => createStyleEntityReader(store, editor, 'exported')(rendering)).toThrow(/invalid STEP argument list/);
  expect(createStyleEntityReader(store, editor)(rendering)?.attributes.slice(0, 4)).toEqual(['#30', 0.4, 1, '.0.']);

  const badRendering = editor.addEntity('IfcSurfaceStyleRendering', ['#30', 0.7, [Number.NaN]]).expressId;
  editor.setAttribute(badRendering, 'Transparency', '0.4');
  expect(() => createStyleEntityReader(store, editor)(badRendering)).toThrow(/Cannot write NaN/);
});

it('#13360 code review round 8 finding 2 refuses unscannable renderings with a rejected Transparency edit in authored mode', async () => {
  const { editor, store } = await fixture('IFC4');
  const rendering = editor.addEntity('IfcSurfaceStyleRendering', ['#30', 0.7, 1, '.0.']).expressId;
  const authored = createStyleEntityReader(store, editor);
  expect(authored(rendering)?.attributes.slice(0, 4)).toEqual(['#30', 0.7, 1, '.0.']);

  for (const bad of ['n/a', 'Infinity', '-Infinity', 'NaN', '$']) {
    editor.setAttribute(rendering, 'Transparency', bad);
    expect(() => authored(rendering), `Transparency=${bad}`).toThrow(/invalid STEP argument list/);
  }

  // Round 7 fallback remains intact for writer-accepted Transparency edits.
  editor.setAttribute(rendering, 'Transparency', '0.4');
  expect(authored(rendering)?.attributes.slice(0, 4)).toEqual(['#30', 0.4, 1, '.0.']);
  editor.setAttribute(rendering, 'Transparency', '');
  expect(authored(rendering)?.attributes.slice(0, 4)).toEqual(['#30', null, 1, '.0.']);
});
