/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { serializeEntityArgs } from '@ifc-lite/export';
import * as stepRecords from '@ifc-lite/export/step-records';
import { expect, it, vi } from 'vitest';
import { fixture, glassFixture, open } from './material-color.oracle.js';
import { asRef, createStyleEntityReader, indexExistingStyles, iterateExportedEntityIds } from './style-entity-reader.js';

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

it('#14996 rejects a malformed colour SELECT before scanning a created rendering for edits', async () => {
  const { editor, store, view } = await fixture('IFC4');
  const id = editor.addEntity('IfcSurfaceStyleRendering', [
    '#30', 0.7, 1, '.0.', null, null, null, null, '.FLAT.',
  ]).expressId;
  editor.setAttribute(id, 'Transparency', '0.4');
  expect(stepRecords.effectiveCreatedRecord(view, id, 'IFC4')?.notWritten).toEqual([
    expect.stringContaining('TransmissionColour'),
  ]);
  expect(createStyleEntityReader(store, editor, 'exported')(id)?.attributes.slice(0, 4)).toEqual([
    30, 0.4, ['IFCNORMALISEDRATIOMEASURE', 1], null,
  ]);
});

// Keep the malformed enum in ReflectanceMethod. A colour SELECT rejects
// it before the overlay scanner sees the argument list (#14996).
it('#13360 code review round 6 finding 3 refuses unwritable renderings and non-scan errors while keeping non-rendering scan fallback', async () => {
  const { editor, store } = await fixture('IFC4');
  const rendering = editor.addEntity('IfcSurfaceStyleRendering', ['#30', 0.7, 1, null, null, null, null, null, '.0.']).expressId;
  editor.setAttribute(rendering, 'Transparency', '0.4');
  expect(() => createStyleEntityReader(store, editor, 'exported')(rendering)).toThrow(/invalid STEP argument list/);

  const scanFailItem = editor.addEntity('IfcStyledItem', ['#10', ['#27'], '.0.']).expressId;
  editor.setAttribute(scanFailItem, 'Transparency', '0.5');
  const authored = createStyleEntityReader(store, editor);
  expect(authored(scanFailItem)?.attributes[0]).toBe('#10');
  expect(indexExistingStyles(store, editor, authored).get(10)).toBe(scanFailItem);

  const badShading = editor.addEntity('IfcSurfaceStyleShading', ['#30', 0.7, [Number.NaN]]).expressId;
  editor.setAttribute(badShading, 'Transparency', '0.5');
  expect(() => authored(badShading)).toThrow(/Cannot write NaN/);
});

it('#13360 code review round 7 finding 3 keeps authored metadata fallback for unscannable renderings', async () => {
  const { editor, store } = await fixture('IFC4');
  const rendering = editor.addEntity('IfcSurfaceStyleRendering', ['#30', 0.7, 1, null, null, null, null, null, '.0.']).expressId;
  editor.setAttribute(rendering, 'Transparency', '0.4');
  expect(() => createStyleEntityReader(store, editor, 'exported')(rendering)).toThrow(/invalid STEP argument list/);
  expect(createStyleEntityReader(store, editor)(rendering)?.attributes).toEqual(['#30', 0.4, 1, null, null, null, null, null, '.0.']);

  const badRendering = editor.addEntity('IfcSurfaceStyleRendering', [
    '#30', 0.7, { typed: { type: 'IfcNormalisedRatioMeasure', value: Number.NaN } },
  ]).expressId;
  editor.setAttribute(badRendering, 'Transparency', '0.4');
  expect(() => createStyleEntityReader(store, editor)(badRendering)).toThrow(/Cannot write NaN/);
});

it('#13360 code review round 8 finding 2 refuses unscannable renderings with a rejected Transparency edit in authored mode', async () => {
  const { editor, store } = await fixture('IFC4');
  const rendering = editor.addEntity('IfcSurfaceStyleRendering', ['#30', 0.7, 1, null, null, null, null, null, '.0.']).expressId;
  const authored = createStyleEntityReader(store, editor);
  expect(authored(rendering)?.attributes).toEqual(['#30', 0.7, 1, null, null, null, null, null, '.0.']);

  for (const bad of ['n/a', 'Infinity', '-Infinity', 'NaN', '$']) {
    editor.setAttribute(rendering, 'Transparency', bad);
    expect(() => authored(rendering), `Transparency=${bad}`).toThrow(/invalid STEP argument list/);
  }

  // Round 7 fallback remains intact for writer-accepted Transparency edits.
  editor.setAttribute(rendering, 'Transparency', '0.4');
  expect(authored(rendering)?.attributes).toEqual(['#30', 0.4, 1, null, null, null, null, null, '.0.']);
  editor.setAttribute(rendering, 'Transparency', '');
  expect(authored(rendering)?.attributes).toEqual(['#30', null, 1, null, null, null, null, null, '.0.']);
});

it.each([true, false])('#14891 reads the latest exported name after a second edit (revision available: %s)', async revisioned => {
  const { editor, store, view } = await fixture('IFC4');
  // The viewer's overlay-only editor exposes a partial view without a revision.
  if (!revisioned) Object.defineProperty(view, 'getMutationRevision', { value: undefined });
  const read = createStyleEntityReader(store, editor, 'exported');
  editor.setAttribute(25, 'Name', 'First');
  expect(read(25)?.attributes[2]).toBe('First');
  editor.setAttribute(25, 'Name', 'Second');
  expect(read(25)?.attributes[2]).toBe('Second');
});

it('#13360 code review round 10 finding 1 returns the unedited source entity for edited unreadable source records', async () => {
  const { editor, store } = await fixture('IFC4', [
    '#50=IFCSURFACESTYLESHADING(#30,.0.);',
    '#51=IFCSURFACESTYLERENDERING(#30,0.7,IFCNORMALISEDRATIOMEASURE(0.8),$,$,$,#30,IFCSPECULAREXPONENT(5.),.0.);',
    '#52=IFCSTYLEDITEM($,(#27),.0.);',
  ].join('\n'));
  const authored = createStyleEntityReader(store, editor);
  const exported = createStyleEntityReader(store, editor, 'exported');

  // Unedited unreadable source records keep today's behaviour.
  const unedited50Authored = authored(50);
  const unedited50Exported = exported(50);
  const unedited51Authored = authored(51);
  const unedited51Exported = exported(51);
  const unedited52Authored = authored(52);
  expect(unedited50Authored?.attributes).toEqual([30, '.0.']);
  expect(unedited50Exported?.attributes).toEqual([30, '.0.']);
  expect(unedited51Authored?.attributes.slice(0, 2)).toEqual([30, 0.7]);
  expect(unedited51Exported?.attributes.slice(0, 2)).toEqual([30, 0.7]);
  expect(unedited52Authored?.attributes).toEqual([null, [27], '.0.']);

  // Pending edits on an unreadable source record are dropped by export, so return the unedited entity.
  editor.setAttribute(50, 'Transparency', '0.4');
  expect(authored(50)?.attributes).toEqual([30, '.0.']);
  expect(exported(50)?.attributes).toEqual([30, '.0.']);

  editor.setEntityType(50, 'IfcSurfaceStyleRendering');
  expect(authored(50)?.type).toBe('IFCSURFACESTYLESHADING');
  expect(exported(50)?.type).toBe('IFCSURFACESTYLESHADING');
  expect(authored(50)?.attributes).toEqual([30, '.0.']);
  expect(exported(50)?.attributes).toEqual([30, '.0.']);

  editor.setAttribute(51, 'Transparency', '0.4');
  expect(authored(51)?.attributes.slice(0, 2)).toEqual([30, 0.7]);
  expect(exported(51)?.attributes.slice(0, 2)).toEqual([30, 0.7]);

  editor.setAttribute(52, 'Name', 'Renamed');
  editor.setPositionalAttribute(52, 0, '#10');
  expect(authored(52)?.attributes).toEqual([null, [27], '.0.']);
  expect(exported(52)?.attributes).toEqual([null, [27], '.0.']);
  expect(indexExistingStyles(store, editor, authored)).toBeInstanceOf(Map);

  // A scannable source record whose rejected REAL value contains the same phrase still keeps the source token.
  editor.setAttribute(29, 'Transparency', "the record's argument list does not scan");
  expect(authored(29)?.attributes[1]).toBe(0);
  expect(exported(29)?.attributes[1]).toBe(0);
});

it('#13360 code review round 9 finding 4 only refuses non-numeric Transparency when effective type has a REAL Transparency slot', async () => {
  const ifc2x3 = await fixture('IFC2X3');
  const read2x3 = createStyleEntityReader(ifc2x3.store, ifc2x3.editor);

  // IFC2X3 IfcSurfaceStyleShading has no Transparency attribute, so the writer skips the edit.
  const shading2x3 = ifc2x3.editor.addEntity('IfcSurfaceStyleShading', ['#30', '.0.']).expressId;
  ifc2x3.editor.setAttribute(shading2x3, 'Transparency', 'n/a');
  expect(read2x3(shading2x3)?.attributes[0]).toBe('#30');

  // Retyping IFC2X3 IfcSurfaceStyleShading -> IfcSurfaceStyleRendering introduces a REAL Transparency slot.
  const toRendering = ifc2x3.editor.addEntity('IfcSurfaceStyleShading', ['.0.']).expressId;
  ifc2x3.editor.setEntityType(toRendering, 'IfcSurfaceStyleRendering');
  ifc2x3.editor.setAttribute(toRendering, 'Transparency', 'n/a');
  expect(() => read2x3(toRendering)).toThrow(/invalid STEP argument list/);

  // Retyping IFC2X3 IfcSurfaceStyleRendering -> IfcSurfaceStyleShading drops the Transparency slot.
  const toShading = ifc2x3.editor.addEntity('IfcSurfaceStyleRendering', ['.0.', 0.5, null, null, null, null, null, null, '.FLAT.']).expressId;
  ifc2x3.editor.setEntityType(toShading, 'IfcSurfaceStyleShading');
  ifc2x3.editor.setAttribute(toShading, 'Transparency', 'n/a');
  expect(read2x3(toShading)?.attributes[0]).toBe('.0.');

  const ifc4 = await fixture('IFC4');
  const read4 = createStyleEntityReader(ifc4.store, ifc4.editor);

  // IfcStyledItem has no Transparency attribute in IFC4.
  const styledItem = ifc4.editor.addEntity('IfcStyledItem', ['#10', ['#27'], '.0.']).expressId;
  ifc4.editor.setAttribute(styledItem, 'Transparency', 'n/a');
  expect(read4(styledItem)?.attributes[0]).toBe('#10');

  // IFC4 IfcSurfaceStyleShading DOES have a REAL Transparency slot and must still refuse.
  const shading4 = ifc4.editor.addEntity('IfcSurfaceStyleShading', ['#30', 0.7, '.0.']).expressId;
  ifc4.editor.setAttribute(shading4, 'Transparency', 'n/a');
  expect(() => read4(shading4)).toThrow(/invalid STEP argument list/);
});

it('#13360 code review round 10 finding 3 memoizes edited source record evaluation per id until the overlay revision changes', async () => {
  const { editor, store } = await fixture('IFC4', '#52=IFCSTYLEDITEM($,(#27),.0.);');
  editor.setAttribute(25, 'Name', 'Edited');
  editor.setAttribute(52, 'Name', 'Renamed');
  const read = createStyleEntityReader(store, editor);

  // Each uncached read decodes once for effectiveSourceRecord and once per extractEntity call (1 + N).
  const decodes = vi.spyOn(store.source, 'decodeUtf8');
  try {
    for (let i = 0; i < 3; i++) {
      expect(read(25)?.attributes[2]).toBe('Edited');
    }
    expect(decodes).toHaveBeenCalledTimes(4);

    decodes.mockClear();
    for (let i = 0; i < 3; i++) {
      expect(read(52)?.attributes).toEqual([null, [27], '.0.']);
    }
    expect(decodes).toHaveBeenCalledTimes(4);

    decodes.mockClear();
    editor.setAttribute(25, 'Name', 'Updated');
    expect(read(25)?.attributes[2]).toBe('Updated');
    expect(read(25)?.attributes[2]).toBe('Updated');
    expect(decodes).toHaveBeenCalledTimes(3);

    decodes.mockClear();
    editor.setPositionalAttribute(29, 1, 0.25);
    for (let i = 0; i < 3; i++) {
      expect(read(29)?.attributes[1]).toBe(0.25);
    }
    expect(decodes).toHaveBeenCalledTimes(4);

    decodes.mockClear();
    editor.setPositionalAttribute(29, 1, null);
    for (let i = 0; i < 3; i++) {
      expect(read(29)?.attributes[1]).toBeNull();
    }
    expect(decodes).toHaveBeenCalledTimes(4);
  } finally {
    decodes.mockRestore();
  }
});

it('#13360 code review round 12 finding 4 bypasses the source record memo for array and object positional edits', async () => {
  const { editor, store } = await glassFixture('IFC4');
  const read = createStyleEntityReader(store, editor, 'exported');
  const decodes = vi.spyOn(store.source, 'decodeUtf8');
  try {
    // Styles accepts a list of references. DiffuseColour is a scalar SELECT.
    editor.setPositionalAttribute(45, 2, ['#29']);
    expect(read(45)?.attributes[2]).toEqual([29]);
    expect(read(45)?.attributes[2]).toEqual([29]);
    expect(decodes).toHaveBeenCalledTimes(2);

    decodes.mockClear();
    editor.setPositionalAttribute(46, 2, [0.2]);
    expect(read(46)?.attributes[2]).toEqual(['IFCNORMALISEDRATIOMEASURE', 0.8]);
    expect(read(46)?.attributes[2]).toEqual(['IFCNORMALISEDRATIOMEASURE', 0.8]);
    expect(decodes).toHaveBeenCalledTimes(2);

    decodes.mockClear();
    editor.setPositionalAttribute(46, 2, { typed: { type: 'IfcNormalisedRatioMeasure', value: 0.4 } });
    expect(read(46)?.attributes[2]).toEqual(['IFCNORMALISEDRATIOMEASURE', 0.4]);
    expect(read(46)?.attributes[2]).toEqual(['IFCNORMALISEDRATIOMEASURE', 0.4]);
    expect(decodes).toHaveBeenCalledTimes(2);
  } finally {
    decodes.mockRestore();
  }
});

it('#13360 review 4906227004 filters declined named REAL edits on created entities', async () => {
  const { editor, store, save } = await fixture('IFC4');
  const colour = editor.addEntity('IfcColourRgb', [null, 1, 0, 0]).expressId;
  editor.setAttribute(colour, 'Red', 'n/a');
  const readAuthored = createStyleEntityReader(store, editor);
  const readExported = createStyleEntityReader(store, editor, 'exported');
  const reopenedInvalid = (await open(save())).store;
  expect(readAuthored(colour)?.attributes[1]).toBe(1);
  expect(readExported(colour)?.attributes[1]).toBe(1);
  expect(reopenedInvalid.getEntity(colour)?.attributes[1]).toBe(1);

  editor.setAttribute(colour, 'Red', '0.25');
  const reopenedValid = (await open(save())).store;
  expect(readAuthored(colour)?.attributes[1]).toBe(0.25);
  expect(readExported(colour)?.attributes[1]).toBe(0.25);
  expect(reopenedValid.getEntity(colour)?.attributes[1]).toBe(0.25);

  const unscannable = editor.addEntity('IfcColourRgb', [null, 1, 0, 0, '.0.']).expressId;
  editor.setAttribute(unscannable, 'Red', 'n/a');
  expect(() => readAuthored(unscannable)).toThrow(/invalid STEP argument list/);
  editor.setAttribute(unscannable, 'Red', '0.25');
  expect(readAuthored(unscannable)?.attributes.slice(1, 4)).toEqual([0.25, 0, 0]);
});

it('#13360 code review round 15 finding 2 skips effectiveCreatedRecord for created entities without schema REAL-slot named edits', async () => {
  const { editor, store } = await fixture('IFC4');
  const material = editor.addEntity('IfcMaterial', ['Old', null, null]).expressId;
  editor.setAttribute(material, 'Name', 'Renamed');
  const badNameItem = editor.addEntity('IfcStyledItem', ['#10', ['#27'], [Number.NaN]]).expressId;
  editor.setAttribute(badNameItem, 'Name', 'Renamed');
  const rgbNameOnly = editor.addEntity('IfcColourRgb', [null, 1, 0, 0, [Number.NaN]]).expressId;
  editor.setAttribute(rgbNameOnly, 'Name', 'Tint');

  const readAuthored = createStyleEntityReader(store, editor);
  const readExported = createStyleEntityReader(store, editor, 'exported');
  const serializer = vi.spyOn(stepRecords, 'effectiveCreatedRecord');
  try {
    expect(readAuthored(material)?.attributes[0]).toBe('Renamed');
    expect(readExported(material)?.attributes[0]).toBe('Renamed');
    expect(readAuthored(badNameItem)?.attributes[2]).toBe('Renamed');
    expect(readExported(badNameItem)?.attributes[2]).toBe('Renamed');
    expect(readAuthored(rgbNameOnly)?.attributes[0]).toBe('Tint');
    expect(readExported(rgbNameOnly)?.attributes[0]).toBe('Tint');
    expect(serializer).toHaveBeenCalledTimes(0);

    const colour = editor.addEntity('IfcColourRgb', [null, 1, 0, 0]).expressId;
    editor.setAttribute(colour, 'Red', 'n/a');
    expect(readAuthored(colour)?.attributes[1]).toBe(1);
    expect(serializer).toHaveBeenCalledTimes(1);
  } finally {
    serializer.mockRestore();
  }
});

it('#13360 Neon r6 item 5 skips out-of-range edits on truncated source records in exported mode while keeping created padding (PRRT_kwDOQ3UF-87Dj5yV)', async () => {
  const { editor, store, save } = await fixture('IFC4', '#50=IFCMATERIALDEFINITIONREPRESENTATION($,$,());');
  const exported = createStyleEntityReader(store, editor, 'exported');

  editor.setPositionalAttribute(50, 3, '#20');
  expect(exported(50)?.attributes).toHaveLength(3);
  expect(exported(50)?.attributes[3]).toBeUndefined();

  editor.setPositionalAttribute(50, 0, 'Short');
  expect(exported(50)?.attributes).toEqual(['Short', null, []]);

  editor.setAttribute(50, 'RepresentedMaterial', '#20');
  expect(exported(50)?.attributes).toEqual(['Short', null, []]);

  // Created truncated records still pad when exported and read in exported mode.
  const created = editor.addEntity('IfcMaterialDefinitionRepresentation', [null, null, []]).expressId;
  editor.setPositionalAttribute(created, 3, '#20');
  expect(exported(created)?.attributes).toEqual([null, null, [], 20]);

  const reopened = (await open(save())).store;
  expect(reopened.getEntity(50)?.attributes).toEqual(['Short', null, []]);
  expect(reopened.getEntity(created)?.attributes).toEqual([null, null, [], 20]);
});

it('#13360 code review round 19 nit 2 skips effectiveSourceRecord for unrelated retypes in iterateExportedEntityIds', async () => {
  const { editor, store, view } = await fixture('IFC4', [
    "#50=IFCWALL('0wall00000000000000000',$,'W',$,$,$,$,$,.NOTDEFINED.);",
    "#51=IFCSLAB('0slab00000000000000000',$,'S',$,$,$,$,$,.FLOOR.);",
  ].join('\n'));
  editor.setEntityType(50, 'IfcWallStandardCase');
  editor.setEntityType(51, 'IfcRoof');

  const scan = vi.spyOn(stepRecords, 'effectiveSourceRecord');
  try {
    expect([...iterateExportedEntityIds(store, view, ['IfcMaterialDefinitionRepresentation'])].map(e => e.expressId)).toEqual([22, 23]);
    expect([...iterateExportedEntityIds(store, view, ['IfcPresentationLayerAssignment', 'IfcPresentationLayerWithStyle'])]).toEqual([]);
    expect([...iterateExportedEntityIds(store, view, ['IfcMaterialDefinitionRepresentation'], [50, 51])]).toEqual([]);
    expect(scan).toHaveBeenCalledTimes(0);

    editor.setEntityType(22, 'IfcProductDefinitionShape');
    editor.setEntityType(50, 'IfcMaterialDefinitionRepresentation');
    expect([...iterateExportedEntityIds(store, view, ['IfcMaterialDefinitionRepresentation'])].map(e => e.expressId).sort((a, b) => a - b)).toEqual([23, 50]);
    expect(scan.mock.calls.map(c => c[1]).sort((a, b) => a - b)).toEqual([22, 50]);
  } finally {
    scan.mockRestore();
  }
});
