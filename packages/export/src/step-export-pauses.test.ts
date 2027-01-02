// SPDX-License-Identifier: MPL-2.0
import { expect, it, vi } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { PropertyValueType, QuantityType, yieldToTask } from '@ifc-lite/data';
import { StepExporter, type StepExportOptions } from './step-exporter.js';
import { parseStep } from './step-subset.js';

async function model(extra: string[] = []) {
  const points = Array.from({ length: 8192 }, (_, i) => '#' + (100 + i) + '=IFCCARTESIANPOINT((0.,0.,0.));');
  const text = [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('Test'),'2;1');",
    "FILE_NAME('test.ifc','2025-01-01T00:00:00',(),(),'','','');", "FILE_SCHEMA(('IFC2X3'));", 'ENDSEC;', 'DATA;',
    "#1=IFCPROJECT('1FNFy8AJeHwwz7wDZHIYIu',$,'Project',$,$,$,$,$,$);",
    "#2=IFCWALL('1FNFy8AJeHwwz7wDZHIYIv',$,'Before',$,$,#4,$,$);",
    '#4=IFCLOCALPLACEMENT($,#5);', '#5=IFCAXIS2PLACEMENT3D(#100,$,$);',
    ...extra, ...points, "#9000=IFCWALL('1FNFy8AJeHwwz7wDZHIYIw',$,'Last',$,$,#4,$,$);", 'ENDSEC;', 'END-ISO-10303-21;',
  ].join('\n');
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'test');
  view.setOnDemandExtractor((id, current) => extractPropertiesOnDemand(store, id, current));
  view.setQuantityExtractor((id, current) => extractQuantitiesOnDemand(store, id, current));
  view.setAttributeExtractor((id, attr) => id === 2 && attr === 'Name' ? 'Before' : null);
  view.setPredefinedSetNames(() => []);
  return { store, view, editor: new StoreEditor(store, view) };
}

function options(): StepExportOptions {
  let seed = 15259;
  return { schema: 'IFC2X3', timeStamp: '2026-01-01T00:00:00', guidRandom: () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  } };
}

// #15259. Cross the budget deterministically, even on a fast machine. The task
// is queued by an actual record read, after the two initial progress callbacks.
it.each(['edit', 'delete', 'undo', 'clear'] as const)('runs tasks between source records and isolates a concurrent %s', async action => {
  const { store, view, editor } = await model();
  view.setAttribute(2, 'Name', 'Reviewed', 'Before');
  view.setProperty(2, 'Pset_Test', 'Label', 'value', PropertyValueType.Label);
  view.setQuantity(2, 'Qto_Test', 'Length', 3.5, QuantityType.Length);
  const last = view.setAttribute(9000, 'Name', 'Reviewed last', 'Last');
  const point = editor.addEntity('IfcCartesianPoint', [[1, 2, 3]]);
  const exporter = new StepExporter(store, view);
  const expected = exporter.export(options());
  const source = store.source;
  const decode = source.decodeUtf8.bind(source);
  let task: Promise<void> | undefined;
  let changed = false, resumed = false, clock = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => clock += 20);
  const read = vi.spyOn(source, 'decodeUtf8').mockImplementation((start, end) => {
    if (!task && start > 3000) task = yieldToTask().then(() => {
      if (action === 'edit') {
        view.setPositionalAttribute(9000, 2, 'Late');
        view.setProperty(2, 'Pset_Test', 'Label', 'late', PropertyValueType.Label);
      } else if (action === 'delete') {
        editor.removeEntity(9000);
        editor.removeEntity(point.expressId);
      } else if (action === 'undo') {
        view.replayRecord(last, 'undo', () => view.setAttribute(9000, 'Name', 'Last', undefined, true));
      } else view.clear();
      changed = true;
    });
    if (changed) resumed = true;
    return decode(start, end);
  });
  try {
    const result = await exporter.exportAsync(options());
    await task;
    expect(resumed, 'another task ran before the final source read').toBe(true);
    expect(result.stats).toEqual(expected.stats);
    expect(Buffer.compare(result.content, expected.content)).toBe(0);
  } finally {
    read.mockRestore();
    now.mockRestore();
  }
});

it('includes edits up to the entities progress turn and keeps concurrent exports independent', async () => {
  const { store, view } = await model();
  const exporter = new StepExporter(store, view);
  const result = await exporter.exportAsync({ ...options(), onProgress: ({ phase }) => {
    if (phase === 'entities') view.setAttribute(2, 'Name', 'From progress');
  } });
  expect(new TextDecoder().decode(result.content)).toContain("'From progress'");
  view.setProperty(2, 'Pset_Test', 'Label', 'value', PropertyValueType.Label);
  const expected = exporter.export(options());
  const pair = await Promise.all([exporter.exportAsync(options()), exporter.exportAsync(options())]);
  for (const saved of pair) {
    expect(saved.stats).toEqual(expected.stats);
    expect(Buffer.compare(saved.content, expected.content)).toBe(0);
  }
});

it('runs tasks while a set deletion walks the property relations', async () => {
  const relations = Array.from({ length: 1024 }, (_, i) =>
    '#' + (20000 + i) + "=IFCRELDEFINESBYPROPERTIES('1FNFy8AJeHwwz7wD" + String(i).padStart(6, '0') + "',$,$,$,(#2),#10);");
  const { store, view } = await model(["#10=IFCPROPERTYSET('1FNFy8AJeHwwz7wDZHIYIx',$,'Pset_Empty',$,());", ...relations]);
  view.deletePropertySet(2, 'Pset_Empty');
  const exporter = new StepExporter(store, view);
  const expected = exporter.export(options());
  const source = store.source;
  const decode = source.decodeUtf8.bind(source);
  let task: Promise<void> | undefined;
  let done = false, readBefore = 0, clock = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => clock += 20);
  const read = vi.spyOn(source, 'decodeUtf8').mockImplementation((start, end) => {
    const text = decode(start, end);
    if (text.includes('IFCRELDEFINESBYPROPERTIES') && !done) {
      readBefore++;
      task ??= yieldToTask().then(() => { done = true; });
    }
    return text;
  });
  try {
    const result = await exporter.exportAsync(options());
    await task;
    expect(readBefore).toBeGreaterThan(0);
    expect(readBefore, 'another task ran before all relations were read').toBeLessThan(relations.length / 2);
    expect(result.stats).toEqual(expected.stats);
    expect(Buffer.compare(result.content, expected.content)).toBe(0);
  } finally {
    read.mockRestore();
    now.mockRestore();
  }
});

it('settles withheld styles against the edits captured when the save began (#15065)', async () => {
  const { store, view } = await model([
    '#10=IFCSTYLEDITEM(#101,(#11),$);',
    '#11=IFCPRESENTATIONSTYLEASSIGNMENT((#12));',
    "#12=IFCSURFACESTYLE('S',.BOTH.,(#13));",
    '#13=IFCSURFACESTYLESHADING(#14);',
    '#14=IFCCOLOURRGB($,1.,0.,0.);',
    "#16=IFCPRESENTATIONLAYERASSIGNMENT('#10',$,(#10,#102),$);",
  ]);
  view.deleteEntity(101);
  const writer = new StepExporter(store, view);
  const expected = writer.export(options());
  let clock = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => clock += 20);
  try {
    const saving = writer.exportSnapshotAsync(options());
    view.deleteEntity(102);
    const saved = await saving;
    const { instances } = parseStep(new TextDecoder().decode(saved.content));
    expect(instances.has(10)).toBe(false);
    expect(instances.has(101)).toBe(false);
    expect(instances.get(102)?.type).toBe('IFCCARTESIANPOINT');
    expect(instances.get(16)?.body).toBe("'#10',$,(#102),$");
    expect(saved.stats.warnings.filter(w => w.includes('Entity #10 (IfcStyledItem) was withheld'))).toHaveLength(1);
    expect(saved.stats).toEqual(expected.stats);
    expect(Buffer.compare(saved.content, expected.content)).toBe(0);
  } finally {
    now.mockRestore();
  }
  const next = writer.export(options());
  expect(parseStep(new TextDecoder().decode(next.content)).instances.has(16)).toBe(false);
  expect(next.stats.warnings.some(w => w.includes('Entity #16 (IfcPresentationLayerAssignment) was withheld'))).toBe(true);
});
