/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseStepValue, stepString, type IfcAttributeValue } from '@ifc-lite/data';
import { generateIfcGuid, splitStepTopLevel } from '@ifc-lite/encoding';
import { MergedExporter, parseStep, serializeEntityArgs, StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { getSchemaRegistryForVersion, IfcParser } from '@ifc-lite/parser';
import { applyStylesInStore } from './apply-style.js';
import { addDoorToStore } from './door.js';
import { addTextMarkupToStore } from './drawing-markup.js';
import { addSpatialZonesToStore } from './spatial-zone.js';
import { addStoreyInStore } from './storey/storey-add.js';
import { editStructuralEntityInStore } from './structural-edit.js';
import { addWindowToStore } from './window.js';
import { addClassificationInStore } from './classification.js';
import { copyBatchInStore } from './copy-batch.js';
import { addCostItemToStore } from './cost.js';
import { mirrorElementsInStore } from './element-mirror.js';
import { addElementTypeToStore, assignTypeInStore } from './element-type.js';
import { resolveAuthoringAnchor } from './resolve-relations.js';
import { reassignElementsToStoreyInStore } from './storey-reassignment.js';
import { splitElementInStore } from './element-split.js';
import { addGroupToStore, readGroupInStore, updateGroupInStore } from './group.js';
import { addOrdinaryElementInStore } from './ordinary-element.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { schemaAttributes } from './schema-attributes.js';
import { addSpaceToStore } from './space.js';
import { parseStepAttributeList } from './step-record-attrs.js';
import { addStructuralAnalysisModelToStore } from './structural-analysis-model.js';

const texts = ['#12', '.A.', '*', '$', '(#1,#2)', "'", '', '101', "Grüße O’Brien's", '  #13  ', "'quoted'"];

// Check the lexical kind as well as the value. A reader can return '*' for
// both a derived attribute and a string containing just one star.
function readText(token: string): unknown {
  if (token.startsWith('(')) return splitStepTopLevel(token.slice(1, -1)).map(readText);
  return token.startsWith("'") ? parseStepValue(token) : { unquoted: token };
}

it.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('%s saves and reopens every EXPRESS text attribute (#14669)', schema => {
  const registry = getSchemaRegistryForVersion(schema);
  const lines: string[] = [];
  const checks: { id: number; index: number; slot: string; value: unknown }[] = [];
  for (const entity of Object.values(registry.entities)) {
    const attrs = entity.allAttributes ?? entity.attributes;
    const bases = attrs.map(attr => {
      // Independent of the builder's slot classification.
      let type = attr.type;
      const seen = new Set<string>();
      while (registry.types[type] && !seen.has(type)) {
        seen.add(type);
        type = registry.types[type];
      }
      return type;
    });
    const strings = bases.map(type => /^STRING\b/.test(type));
    if (!strings.includes(true)) continue;
    for (const text of texts) {
      const id = lines.length + 1;
      const values: Record<string, unknown> = {};
      attrs.forEach((attr, index) => {
        if (strings[index]) {
          const value = attr.isArray || attr.isList || attr.isSet ? [text] : text;
          values[attr.name] = value;
          checks.push({ id, index, slot: entity.name + '.' + attr.name, value });
        } else if (/^BINARY\b/.test(bases[index])) {
          values[attr.name] = attr.optional ? null : (attr.isArray || attr.isList || attr.isSet ? ['"00"'] : '"00"');
        } else {
          values[attr.name] = registry.enums[attr.type]?.[0] ?? (attr.optional ? null : '#1');
        }
      });
      const args = schemaAttributes(registry, entity.name, values, 'test') as IfcAttributeValue[];
      // A script can explicitly supply literals to the positional API. Copy
      // that record through the same lexical reader used for deep copies.
      const scripted = args.map((arg, i) => !strings[i] ? arg : Array.isArray(arg) ? [stepString(text)] : stepString(text));
      const write = (values: IfcAttributeValue[]) => serializeEntityArgs(entity.name, values, schema);
      const script = write(scripted);
      for (const body of [write(args), script, write(parseStepAttributeList(script))]) {
        lines.push(`#${lines.length + 1}=${entity.name.toUpperCase()}(${body});`);
      }
    }
  }
  const file = parseStep(['ISO-10303-21;', 'HEADER;', "FILE_SCHEMA(('" + schema + "'));", 'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;'].join('\n'));
  const failures: string[] = [];
  for (const { id, index, slot, value } of checks) {
    for (const [offset, path] of ['builder', 'script', 'copy'].entries()) {
      const token = splitStepTopLevel(file.instances.get(id + offset)!.body)[index];
      if (JSON.stringify(readText(token)) !== JSON.stringify(value)) failures.push(path + ' ' + slot + ' ' + JSON.stringify(value) + ' -> ' + token);
    }
  }
  expect(checks.length).toBe({ IFC2X3: 1783, IFC4: 2595, IFC4X3: 2947 }[schema] * texts.length);
  expect(failures.slice(0, 8), failures.length + ' of ' + (3 * checks.length) + ' text writes changed').toEqual([]);
}, 30_000);

it('saves and reopens every EXPRESS BINARY attribute across IFC2X3, IFC4 and IFC4X3', () => {
  const covered: string[] = [];
  for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
    const registry = getSchemaRegistryForVersion(schema);
    for (const entity of Object.values(registry.entities)) {
      const attrs = entity.allAttributes ?? entity.attributes;
      const binaries = attrs.map(attr => {
        let type = attr.type;
        const seen = new Set<string>();
        while (registry.types[type] && !seen.has(type)) {
          seen.add(type);
          type = registry.types[type];
        }
        return /^BINARY\b/.test(type);
      });
      if (!binaries.includes(true)) continue;
      const values: Record<string, unknown> = {};
      const expectedTokens: { index: number; slot: string; token: string }[] = [];
      attrs.forEach((attr, index) => {
        const isList = attr.isArray || attr.isList || attr.isSet;
        if (binaries[index]) {
          values[attr.name] = isList ? ['"0ff"', '"3a"'] : '"0ff"';
          expectedTokens.push({
            index,
            slot: `${schema}:${entity.name}.${attr.name}`,
            token: isList ? '("0FF","3A")' : '"0FF"',
          });
        } else {
          values[attr.name] = registry.enums[attr.type]?.[0] ?? (attr.optional ? null : '#1');
        }
      });
      const args = schemaAttributes(registry, entity.name, values, 'test') as IfcAttributeValue[];
      const scripted = args.map((arg, i) => !binaries[i] ? arg : Array.isArray(arg) ? ['0ff', '3a'] : '0ff');
      const write = (v: IfcAttributeValue[]) => serializeEntityArgs(entity.name, v, schema);
      const builder = write(args);
      const script = write(scripted);
      const copy = write(parseStepAttributeList(builder));
      const file = parseStep([
        'ISO-10303-21;', 'HEADER;', `FILE_SCHEMA(('${schema}'));`, 'ENDSEC;', 'DATA;',
        `#1=${entity.name.toUpperCase()}(${builder});`,
        `#2=${entity.name.toUpperCase()}(${script});`,
        `#3=${entity.name.toUpperCase()}(${copy});`,
        'ENDSEC;', 'END-ISO-10303-21;',
      ].join('\n'));
      for (const { index, slot, token } of expectedTokens) {
        covered.push(slot);
        for (const [offset, path] of ['builder', 'script', 'copy'].entries()) {
          expect(splitStepTopLevel(file.instances.get(1 + offset)!.body)[index], `${slot} ${path}`).toBe(token);
        }
      }
    }
  }
  expect(covered.sort()).toEqual([
    'IFC2X3:IfcPixelTexture.Pixel',
    'IFC4:IfcBlobTexture.RasterCode',
    'IFC4:IfcPixelTexture.Pixel',
    'IFC4X3:IfcBlobTexture.RasterCode',
    'IFC4X3:IfcPixelTexture.Pixel',
  ]);
});

const sample = readFileSync(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url), 'utf8');
async function session(input = sample) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(input).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  const editor = new StoreEditor(store, view);
  const save = () => parseStep(new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4' }).content)).instances;
  return { store, view, editor, save };
}

it('keeps text on positional and schema-driven builders alongside real references and enums (#14669)', async () => {
  const { store, view, editor, save } = await session();
  const anchor = resolveSpatialAnchor(store, 42, view);
  const context = { store, mutationView: view, ownerHistoryId: null };
  const names = { Name: '#12', Description: '$', ObjectType: '*' };
  const group = addGroupToStore(context, { ...names, RelatedObjects: [] });
  const space = addSpaceToStore(editor, anchor, { ...names, LongName: '.A.', Position: [0, 0, 0], Width: 1, Depth: 1, Height: 3 });
  const analysis = addStructuralAnalysisModelToStore(editor, anchor, names);
  const item = addCostItemToStore(editor, { schema: 'IFC4', ownerHistoryId: null }, { ...names, Identification: '.A.' });
  const classification = addClassificationInStore(store, editor, { System: '.A.', Identification: '#12', Name: '$', Location: '*' });
  const rows = save();
  const slots = (id: number) => splitStepTopLevel(rows.get(id)!.body);
  for (const id of [group.expressId, space.spaceId, analysis.analysisModelId, item]) {
    expect.soft(slots(id).slice(2, 5), rows.get(id)!.type).toEqual(["'#12'", "'$'", "'*'"]);
  }
  expect(slots(space.spaceId).slice(5, 10)).toEqual([expect.stringMatching(/^#\d+$/), expect.stringMatching(/^#\d+$/), "'.A.'", '.ELEMENT.', '.INTERNAL.']);
  expect(slots(item)[5]).toBe("'.A.'");
  expect(slots(classification).slice(0, 3)).toEqual(["'*'", "'#12'", "'$'"]);
  const current = readGroupInStore(context, group);
  expect(current).toMatchObject(names);
  updateGroupInStore(context, current, { Name: '$', Description: '#12', ObjectType: '.A.', RelatedObjects: [] });
  expect(splitStepTopLevel(save().get(group.expressId)!.body).slice(2)).toEqual(["'$'", "'#12'", "'.A.'"]);
});

it.each(['shared', 'own'] as const)('copies product text with a %s shape, never walking a quoted reference (#14669)', async shape => {
  const { store, editor, save } = await session(sample
    .replace("'Wall',$,$,#1235,#1230,$,$", () => "'#12','$','*',#1235,#1230,'.A.',.NOTDEFINED.")
    .replace('#1230=IFCPRODUCTDEFINITIONSHAPE($,$,', "#1230=IFCPRODUCTDEFINITIONSHAPE('#1230','*',"));
  const [made] = copyBatchInStore(store, editor, [1222], [{ offset: [2, 0, 0] }], { shape });
  const rows = save();
  const args = splitStepTopLevel(rows.get(made.copyId)!.body);
  expect(args.slice(2, 5)).toEqual(["'#12'", "'$'", "'*'"]);
  expect(args.slice(7)).toEqual(["'.A.'", '.NOTDEFINED.']);
  if (shape === 'shared') return;
  expect(args[6]).not.toBe('#1230');
  expect(rows.get(Number(args[6].slice(1)))!.body).toMatch(/^'#1230','\*',\(#/);
});

it('preserves the name of both split pieces when merged and renumbered (#14669)', async () => {
  const { store, editor, view } = await session();
  const id = addOrdinaryElementInStore(editor, resolveSpatialAnchor(store, 42, view), {
    kind: 'wall', params: { Name: '#12', Start: [0, 5, 0], End: [8, 5, 0], Thickness: .2, Height: 3 },
  });
  splitElementInStore(store, editor, id, { kind: 'wall', distance: 2 });
  const result = await new MergedExporter([
    { id: 'a', name: 'Base', dataStore: (await session()).store },
    { id: 'b', name: 'Edited', dataStore: store, mutationView: view },
  ]).exportAsync({ schema: 'IFC4' });
  const rows = parseStep(new TextDecoder().decode(result.content)).instances;
  expect([...rows.values()].filter(row => row.type === 'IFCWALL' && splitStepTopLevel(row.body)[2] === "'#12'")).toHaveLength(2);
});

it('does not walk a label that names its own session-created shape (#14669)', async () => {
  const { store, editor, save } = await session();
  const shape = editor.addEntity('IfcProductDefinitionShape', [null, stepString('$'), ['#1251', '#1261']]);
  editor.setPositionalAttribute(shape.expressId, 0, stepString('#' + shape.expressId));
  editor.setPositionalAttribute(1222, 6, '#' + shape.expressId);
  const [made] = copyBatchInStore(store, editor, [1222], [{ offset: [2, 0, 0] }]);
  const rows = save();
  const copiedShape = splitStepTopLevel(rows.get(made.copyId)!.body)[6];
  expect(copiedShape).not.toBe('#' + shape.expressId);
  expect(rows.get(Number(copiedShape.slice(1)))!.body).toBe(`'#${shape.expressId}','$',(#1251,#1261)`);
});

it('marks style, storey, zone, markup, structural edit and custom operation text (#14669)', async () => {
  const { store, view, editor, save } = await session();
  const anchor = resolveSpatialAnchor(store, 42, view);
  const [style] = applyStylesInStore(editor, store, [{ products: [1222], name: '#12', color: { red: 1, green: 0, blue: 0 } }]);
  const level = addStoreyInStore(store, editor, { Name: '#12', LongName: '.A.', Description: '$', Elevation: 3 });
  const zone = addSpatialZonesToStore(editor, anchor, {
    LongName: '.A.', ObjectType: '*', Description: '$', RelatedElements: [[1222]],
    zones: [{ Name: '#12', Position: [0, 0, 0], Width: 2, Depth: 3, Height: 4 }],
  });
  const note = addTextMarkupToStore(editor, anchor, anchor.bodyContextId, { Name: '.A.', position: { x: 0, y: 0 }, text: '#12' });
  const analysis = addStructuralAnalysisModelToStore(editor, anchor, { Name: 'Before' });
  editStructuralEntityInStore(store, editor, analysis.analysisModelId, { Name: '.A.' });
  const door = addDoorToStore(editor, anchor, { Position: [1, 1, 0], Height: 2, Width: 1, OperationType: '#12' });
  const window = addWindowToStore(editor, anchor, { Position: [1, 1, 0], Height: 2, Width: 1, PartitioningType: '$' });
  const rows = save();
  const slots = (id: number) => splitStepTopLevel(rows.get(id)!.body);
  expect(slots(style.surfaceStyleId!).slice(0, 2)).toEqual(["'#12'", '.BOTH.']);
  expect(slots(level.storeyId).slice(2, 4)).toEqual(["'#12'", "'$'"]);
  expect(slots(level.storeyId)[7]).toBe("'.A.'");
  expect(slots(zone.zoneIds[0]).slice(2, 5)).toEqual(["'#12'", "'$'", "'*'"]);
  expect(slots(zone.zoneIds[0]).slice(7)).toEqual(["'.A.'", '.CONSTRUCTION.']);
  expect(slots(note.textLiteralId)[0]).toBe("'#12'");
  expect(slots(note.annotationId)[2]).toBe("'.A.'");
  expect(slots(analysis.analysisModelId)[2]).toBe("'.A.'");
  expect(slots(door.doorId).slice(-2)).toEqual(['.USERDEFINED.', "'#12'"]);
  expect(slots(window.windowId).slice(-2)).toEqual(['.USERDEFINED.', "'$'"]);
});

it.each([
  { kind: 'unset', value: '$', token: '$' },
  { kind: 'literal', value: stepString('$'), token: "'$'" },
])('copies a dollar ($kind) from a positional edit and a created shape (#14669)', async ({ value, token }) => {
  const { store, editor, save } = await session();
  editor.setPositionalAttribute(1222, 3, value);
  const shape = editor.addEntity('IfcProductDefinitionShape', [value, null, ['#1251', '#1261']]);
  editor.setPositionalAttribute(shape.expressId, 1, value);
  editor.setPositionalAttribute(1222, 6, '#' + shape.expressId);
  const [made] = copyBatchInStore(store, editor, [1222], [{ offset: [2, 0, 0] }]);
  const rows = save();
  const slots = (id: number) => splitStepTopLevel(rows.get(id)!.body);
  const copiedShape = Number(slots(made.copyId)[6].slice(1));
  expect(copiedShape).not.toBe(shape.expressId);
  for (const id of [1222, made.copyId]) expect.soft(slots(id)[3]).toBe(token);
  for (const id of [shape.expressId, copiedShape]) expect.soft(slots(id).slice(0, 2)).toEqual([token, token]);
});

it('distinguishes omitted and literal dollars on a mirrored door type and its relationship (#14669)', async () => {
  const { store, view, editor, save } = await session();
  const { doorId, shapeRepId, solidId } = addDoorToStore(editor, resolveSpatialAnchor(store, 42, view), {
    Position: [1, 1, 0], Height: 2, Width: 1, OperationType: 'SINGLE_SWING_LEFT',
  });
  const anchor = resolveAuthoringAnchor(store, view);
  const { typeId } = addElementTypeToStore(editor, anchor,
    { Type: 'IfcDoorType', Name: 'Shared', PredefinedType: 'DOOR', OperationType: 'SINGLE_SWING_LEFT' });
  editor.setPositionalAttribute(typeId, 3, '$');
  editor.setPositionalAttribute(typeId, 4, stepString('$'));
  assignTypeInStore(editor, anchor, typeId, [doorId], []);
  const rel = view.getNewEntities().find(row => row.type.toUpperCase() === 'IFCRELDEFINESBYTYPE')!;
  editor.setPositionalAttribute(rel.expressId, 2, stepString('$'));
  editor.setPositionalAttribute(rel.expressId, 3, '$');
  editor.setPositionalAttribute(shapeRepId, 1, '$');
  editor.setPositionalAttribute(shapeRepId, 2, stepString('$'));
  mirrorElementsInStore(store, editor, [doorId], { axis: [[0, 0], [0, 10]] });
  const rows = [...save().values()];
  const mirrored = rows.find(row => row.type === 'IFCDOORTYPE' && row.body.includes('.SINGLE_SWING_RIGHT.'))!;
  const binding = rows.find(row => row.type === 'IFCRELDEFINESBYTYPE' && row.body.includes('(#' + doorId + ')'))!;
  const mapped = rows.find(row => row.type === 'IFCSHAPEREPRESENTATION' && row.body.endsWith(',(#' + solidId + ')'))!;
  expect.soft(splitStepTopLevel(mapped.body).slice(1, 3)).toEqual(['$', "'$'"]);
  expect.soft(splitStepTopLevel(mirrored.body).slice(3, 5)).toEqual(['$', "'$'"]);
  expect.soft(splitStepTopLevel(binding.body).slice(2, 4)).toEqual(["'$'", '$']);
});

it('keeps a cleared Description and literal Name when splitting a storey membership (#14669)', async () => {
  const { store, editor, save } = await session();
  const level = addStoreyInStore(store, editor, { Name: 'Destination', Elevation: 3 });
  // Both hosted windows follow the wall. Keep an unrelated member on the source storey.
  const note = editor.addEntity('IfcAnnotation', [generateIfcGuid(), null, 'Unmoved', null, null, null, null]);
  editor.setPositionalAttribute(1223, 4, ['#1262', '#1222', '#1407', '#' + note.expressId]);
  editor.setPositionalAttribute(1223, 2, stepString('$'));
  editor.setPositionalAttribute(1223, 3, '$');
  reassignElementsToStoreyInStore(store, editor, [1222], 42, level.storeyId);
  const split = [...save().values()].find(row => row.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE'
    && row.body.endsWith(',(#1262,#1222,#1407),#' + level.storeyId))!;
  expect(splitStepTopLevel(split.body).slice(2, 4)).toEqual(["'$'", '$']);
});
