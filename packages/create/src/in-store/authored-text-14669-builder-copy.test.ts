/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { stepString } from '@ifc-lite/data';
import { splitStepTopLevel } from '@ifc-lite/encoding';
import { parseStep, StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { addClassificationInStore } from './classification.js';
import { copyBatchInStore } from './copy-batch.js';
import { copyProductInStore, createCopyContext } from './copy-product.js';
import { addTextMarkupToStore } from './drawing-markup.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { resolveDuplicateSource } from './resolve-source.js';

const sample = readFileSync(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url), 'utf8');
async function session(input = sample) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const exportText = () => new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4' }).content);
  return { store, view, editor, exportText };
}

for (const source of ['live', 'reopened'] as const) {
  // #29 is hello-wall's plan annotation context. Exercise STEP string handling
  // in both text slots, including raw BoxAlignment input outside the layout vocabulary.
  it.each([
    ['#29', '$'], ['$', '#29'], ['.RIGHT.', '*'], ['*', '.RIGHT.'],
  ])(`copies ${source} markup with Literal %s and BoxAlignment %s beside real references (#14669)`, async (text, boxAlignment) => {
    const first = await session();
    const anchor = resolveSpatialAnchor(first.store, 42, first.view);
    const note = addTextMarkupToStore(first.editor, anchor, 29, {
      position: { x: 2, y: 3 }, extent: { sizeX: 4, sizeY: 1 }, text, boxAlignment,
    });
    const authored = first.editor.getNewEntity(note.textLiteralId)!.attributes;
    const current = source === 'live' ? first : await session(first.exportText());
    const [copy] = copyBatchInStore(current.store, current.editor, [note.annotationId], [{ offset: [2, 0, 0] }], { shape: 'own' });

    const output = current.exportText();
    const { store } = await session(output);
    const rows = parseStep(output).instances;
    const slots = (id: number, type: string) => {
      expect(store.getEntity(id)?.type).toBe(type);
      return splitStepTopLevel(rows.get(id)!.body);
    };
    const ref = (token: string, singleton = false) => {
      const match = (singleton ? /^\(#(\d+)\)$/ : /^#(\d+)$/).exec(token);
      expect(match, token).not.toBeNull();
      return Number(match![1]);
    };
    const inspect = (id: number) => {
      const annotation = slots(id, 'IFCANNOTATION');
      const placement = ref(annotation[5]);
      expect(ref(slots(placement, 'IFCLOCALPLACEMENT')[0])).toBe(anchor.storeyPlacementId);
      const shape = ref(annotation[6]);
      const rep = ref(slots(shape, 'IFCPRODUCTDEFINITIONSHAPE')[2], true);
      const representation = slots(rep, 'IFCSHAPEREPRESENTATION');
      expect(representation[0]).toBe('#29');
      const literal = ref(representation[3], true);
      const args = slots(literal, 'IFCTEXTLITERALWITHEXTENT');
      const axis = ref(args[1]);
      const extent = ref(args[3]);
      expect(args).toEqual([`'${text}'`, `#${axis}`, '.RIGHT.', `#${extent}`, `'${boxAlignment}'`]);
      const decoded = store.getEntity(literal)!.attributes;
      expect([decoded[0], decoded[1], decoded[3], decoded[4]]).toEqual([text, axis, extent, boxAlignment]);
      const point = ref(slots(axis, 'IFCAXIS2PLACEMENT2D')[0]);
      expect(store.getEntity(point)).toMatchObject({ type: 'IFCCARTESIANPOINT', attributes: [[2, 3]] });
      expect(store.getEntity(extent)).toMatchObject({ type: 'IFCPLANAREXTENT', attributes: [4, 1] });
      return { placement, shape, rep, literal, axis, extent, point };
    };
    expect(store.getEntity(29)?.type).toBe('IFCGEOMETRICREPRESENTATIONSUBCONTEXT');
    const original = inspect(note.annotationId);
    expect(original).toMatchObject({
      placement: note.placementId, shape: note.productShapeId, rep: note.shapeRepId, literal: note.textLiteralId,
    });
    expect([`#${original.axis}`, `#${original.extent}`]).toEqual([authored[1], authored[3]]);
    const owned = new Set(Object.values(original));
    for (const id of Object.values(inspect(copy.copyId))) expect(owned.has(id)).toBe(false);
  });
}

// Deliberately malformed members must not make a surviving reference into
// text, or a quoted token into a reference. The source is the metre sample.
const millimetres = sample.replace('.LENGTHUNIT.,$,.METRE.', '.LENGTHUNIT.,.MILLI.,.METRE.');
const units = '(#2,#8,#3,#4)';
it.each([
  { kind: 'null in containment', input: millimetres.replace('(#1262,#1222,#1407)', '(#1262,$,#1222,#1407)'), native: 1000 },
  { kind: 'null before length', input: millimetres.replace(units, '($,#2,#8,#3,#4)'), native: 1000 },
  // A long list is still one attribute. The record width limit applies at the outer level.
  { kind: '257 unit members', input: millimetres.replace(units, '(' + '$,'.repeat(256) + '#2)'), native: 1000 },
  { kind: 'no length declared', input: millimetres.replace(units, '(#8,#3,#4)'), native: 1 },
])('keeps text, placement and scale through builder and copy with $kind (#14669)', async ({ input, native }) => {
  const { store, view, editor, exportText } = await session(input);
  const anchor = resolveSpatialAnchor(store, 42, view);
  expect(anchor.lengthUnitScale).toBe(1 / native);
  const note = addTextMarkupToStore(editor, anchor, 29, {
    position: { x: 1, y: 2 }, text: '#9', extent: { sizeX: 3, sizeY: 1 },
  });
  editor.setPositionalAttribute(1222, 2, stepString('#9'));
  const [wall] = copyBatchInStore(store, editor, [1222], [{ offset: [2, 0, 0] }]);
  expect(wall.storeyId).toBe(42);
  const { store: saved } = await session(exportText());
  const attrs = (id: unknown, type: string) => {
    expect(typeof id).toBe('number');
    const record = saved.getEntity(Number(id))!;
    expect(record.type).toBe(type);
    return record.attributes;
  };
  const literal = attrs(note.textLiteralId, 'IFCTEXTLITERALWITHEXTENT');
  expect(literal[0]).toBe('#9');
  expect(attrs(literal[3], 'IFCPLANAREXTENT')).toEqual([3 * native, native]);
  const at = attrs(literal[1], 'IFCAXIS2PLACEMENT2D');
  expect(attrs(at[0], 'IFCCARTESIANPOINT')[0]).toEqual([native, 2 * native]);
  for (const [id, x] of [[1222, 0], [wall.copyId, 2 * native]]) {
    const product = attrs(id, 'IFCWALL');
    expect(product[2]).toBe('#9');
    const placement = attrs(product[5], 'IFCLOCALPLACEMENT');
    expect(placement[0]).toBe(anchor.storeyPlacementId);
    const axes = attrs(placement[1], 'IFCAXIS2PLACEMENT3D');
    expect(attrs(axes[0], 'IFCCARTESIANPOINT')[0]).toEqual([x, 0, 0]);
  }
});

// #1246 is both the actual Pset_WallCommon and a literal Name. A null
// RelatedObjects member does not name a wall, even next to a real one.
function withOwners(input: string, members: string): string {
  return input.replace(',$,$,$,(#1222),#1246);', () => `,$,'#1246','$',(${members}),#1246);`);
}

it.each([
  { members: '$,#1222', inherited: true },
  { members: '$', inherited: false },
  { members: "$,'#1222'", inherited: false },
  { members: "$,'#1262',#1222", inherited: true },
  { members: '$,1222', inherited: false },
])('copies the property association for actual owners only with ($members) (#14669)', async ({ members, inherited }) => {
  const { store, editor, view, exportText } = await session(withOwners(millimetres, members));
  // Check selection before any new relationship exists, then check the
  // actual edge before the writer has a chance to filter or change it.
  for (const overlay of [undefined, editor]) {
    const source = resolveDuplicateSource(store, 1222, overlay);
    const owners = source.associations?.filter(a => a.relId === 1247).map(a => a.relatedIds);
    expect.soft(owners, overlay ? 'live reader' : 'file reader').toEqual(inherited ? [[1222]] : []);
  }
  const [copy] = copyBatchInStore(store, editor, [1222], [{ offset: [1, 0, 0] }]);
  const staged = view.getNewEntities().filter(row =>
    row.type.toUpperCase() === 'IFCRELDEFINESBYPROPERTIES' && row.attributes[5] === '#1246');
  expect.soft(staged.map(row => row.attributes[4]), 'before export').toEqual(inherited ? [[`#${copy.copyId}`]] : []);
  const output = exportText();
  const rows = parseStep(output).instances;
  const original = splitStepTopLevel(rows.get(1247)!.body);
  expect(original.slice(2)).toEqual(["'#1246'", "'$'", `(${members})`, '#1246']);
  const links = [...rows].filter(([id, row]) => id !== 1247 && row.type === 'IFCRELDEFINESBYPROPERTIES')
    .map(([, row]) => splitStepTopLevel(row.body).slice(2))
    .filter(args => args[3] === '#1246');
  expect(links).toEqual(inherited ? [["'#1246'", "'$'", `(#${copy.copyId})`, '#1246']] : []);
  const { store: reopened } = await session(output);
  expect(reopened.getEntity(copy.copyId)?.type).toBe('IFCWALL');
  expect(reopened.getEntity(1246)?.type).toBe('IFCPROPERTYSET');
});

it.each([
  { kind: 'literal', original: '$,#1222', value: stepString('#1222'), inherited: false },
  { kind: 'reference', original: "$,'#1222'", value: '#1222', inherited: true },
])('uses the edited $kind next to a null member before and after reopening (#14669)', async ({ original, value, inherited }) => {
  const current = await session(withOwners(millimetres, original));
  current.editor.setPositionalAttribute(1247, 4, [null, value]);
  const hasLink = ({ store, editor }: typeof current) =>
    resolveDuplicateSource(store, 1222, editor).associations?.some(a => a.relId === 1247);
  expect.soft(hasLink(current), 'edited reader').toBe(inherited);
  const output = current.exportText();
  const args = splitStepTopLevel(parseStep(output).instances.get(1247)!.body);
  expect(args[4]).toBe(inherited ? '($,#1222)' : "($,'#1222')");
  expect(hasLink(await session(output))).toBe(inherited);
});

function oversized(id: number): string {
  const line = millimetres.split('\n').find(row => row.startsWith(`#${id}=`))!.trim();
  const width = splitStepTopLevel(line.slice(line.indexOf('(') + 1, -2)).length;
  return millimetres.replace(line, () => line.slice(0, -2) + ',$'.repeat(257 - width) + ');');
}

it.each([
  { kind: '257 project attributes', input: oversized(1) },
  { kind: '257 assignment attributes', input: oversized(9) },
  { kind: '257 SI unit attributes', input: oversized(2) },
  { kind: 'null owner and oversized assignment', input: withOwners(oversized(9), '$,#1222') },
  { kind: 'null replacing length', input: millimetres.replace(units, '($,#8,#3,#4)') },
  { kind: 'missing unit target', input: millimetres.replace(units, '(#999999,#8,#3,#4)') },
])('refuses length writes but preserves classification text with $kind (#14669)', async ({ input }) => {
  const { store, editor, view, exportText } = await session(input);
  expect(() => addTextMarkupToStore(editor, resolveSpatialAnchor(store, 42, view), 29, {
    position: { x: 1, y: 2 }, text: '#9',
  })).toThrow(/length unit cannot be read/);
  expect(() => copyProductInStore(createCopyContext(store, editor), 1222, { offset: [2, 0, 0] }))
    .toThrow(/length unit cannot be read/);
  // The selection preview may translate the precise error above into a
  // placement refusal. The batch must still be atomic.
  expect(() => copyBatchInStore(store, editor, [1222], [{ offset: [2, 0, 0] }])).toThrow();
  expect(view.hasPendingChanges()).toBe(false);

  // Classification needs no length. The #9 spelling belongs to text here.
  const id = addClassificationInStore(store, editor, { System: '.A.', Identification: '#9', Name: '$', Location: '*' });
  const output = exportText();
  const row = parseStep(output).instances.get(id)!;
  expect(splitStepTopLevel(row.body).slice(0, 4)).toEqual(["'*'", "'#9'", "'$'", expect.stringMatching(/^#\d+$/)]);
  const { store: reopened } = await session(output);
  const reference = reopened.getEntity(id)!.attributes;
  expect(reference.slice(0, 3)).toEqual(['*', '#9', '$']);
  const system = reopened.getEntity(Number(reference[3]))!;
  expect(system.type).toBe('IFCCLASSIFICATION');
  expect(system.attributes[3]).toBe('.A.');
});
