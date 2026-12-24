/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14567: `IfcRelAdheresToElement` (IFC4X3) attaches surface features, such as
 * road markings, to an element. A visible-only export and a subset did not know
 * it, so a feature stayed behind without its host, or did not come with it.
 */

import { describe, expect, it } from 'vitest';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';
import { buildSubset, parseStep, selectSubsetSeeds, serializeSubset } from './step-subset.js';

const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;

/** Slab #30 has the features #40 and #41, slab #31 has #42, and #43 adheres to nothing. */
const model = (adheres = `#60=IFCRELADHERESTOELEMENT(${guid(60)},$,$,$,#30,(#40,#41));`) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,$,$);
#10=IFCBUILDINGSTOREY(${guid(10)},$,'A',$,$,$,$,$,$,0.);
#11=IFCBUILDINGSTOREY(${guid(11)},$,'B',$,$,$,$,$,$,3.);
#12=IFCRELAGGREGATES(${guid(12)},$,$,$,#1,(#10,#11));
#30=IFCSLAB(${guid(30)},$,'SlabA',$,$,$,$,$,$);
#31=IFCSLAB(${guid(31)},$,'SlabB',$,$,$,$,$,$);
#40=IFCSURFACEFEATURE(${guid(40)},$,'Mark1',$,$,$,$,$,$);
#41=IFCSURFACEFEATURE(${guid(41)},$,'Mark2',$,$,$,$,$,$);
#42=IFCSURFACEFEATURE(${guid(42)},$,'Mark3',$,$,$,$,$,$);
#43=IFCSURFACEFEATURE(${guid(43)},$,'Loose',$,$,$,$,$,$);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(50)},$,$,$,(#30),#10);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(51)},$,$,$,(#31),#11);
${adheres}
#61=IFCRELADHERESTOELEMENT(${guid(61)},$,$,$,#31,(#42));
ENDSEC;
END-ISO-10303-21;
`;

/** The slabs, surface features and adherences (`60: [40,41]`) of a STEP file; fails on a dangling reference. */
function contents(step: string) {
  const defined = new Set([...step.matchAll(/^#(\d+)\s*=/gm)].map((m) => m[1]));
  for (const [, id] of step.matchAll(/#(\d+)/g)) expect(defined, `#${id} is defined`).toContain(id);
  const products = [...step.matchAll(/^#(\d+)\s*=\s*IFC(?:SLAB|SURFACEFEATURE)\(/gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
  const adheres = Object.fromEntries([...step.matchAll(/^#(\d+)\s*=\s*IFCRELADHERESTOELEMENT\(.*,#(\d+),\((.*)\)\);/gm)]
    .map((m) => [Number(m[2]), m[3].split(',').map((ref) => Number(ref.trim().slice(1)))]));
  return { products, adheres };
}

async function exportVisible(
  visibility: { hidden?: number[]; isolated?: number[] }, step = model(), edit?: (editor: StoreEditor) => void,
) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  edit?.(new StoreEditor(store, view));
  const { content } = new StepExporter(store, view).export({
    schema: 'IFC4X3', visibleOnly: true, applyMutations: true,
    hiddenEntityIds: new Set(visibility.hidden ?? []),
    isolatedEntityIds: visibility.isolated ? new Set(visibility.isolated) : null,
  });
  return contents(new TextDecoder().decode(content));
}

describe('surface features in a visible-only export (#14567)', () => {
  it('brings the features of an isolated host, and leaves those of the host outside the isolation', async () => {
    expect(await exportVisible({ isolated: [30] })).toEqual({ products: [30, 40, 41], adheres: { 30: [40, 41] } });
  });

  it('leaves out a feature that is hidden itself', async () => {
    expect(await exportVisible({ isolated: [30], hidden: [41] })).toEqual({ products: [30, 40], adheres: { 30: [40] } });
    expect(await exportVisible({ hidden: [42] })).toEqual({ products: [30, 31, 40, 41, 43], adheres: { 30: [40, 41] } });
  });

  it('does not leave the features of a hidden host behind', async () => {
    expect(await exportVisible({ hidden: [30] })).toEqual({ products: [31, 42, 43], adheres: { 31: [42] } });
  });

  it('reads a relation of the session, created or edited', async () => {
    const created = (editor: StoreEditor) => {
      editor.addEntity('IfcRelAdheresToElement', ['0000000000000000000900', null, null, null, '#31', ['#43']]);
    };
    expect((await exportVisible({ hidden: [31] }, model(), created)).products).toEqual([30, 40, 41]);
    expect((await exportVisible({ isolated: [31] }, model(), created)).products).toEqual([31, 42, 43]);
    const edited = (editor: StoreEditor) => { editor.setPositionalAttribute(60, 5, ['#40']); };
    expect((await exportVisible({ hidden: [30] }, model(), edited)).products).toEqual([31, 41, 42, 43]);
  });

  it('writes the relation with the host it was moved to, and not one that was deleted', async () => {
    const moved = (editor: StoreEditor) => {
      editor.removeEntity(61);
      editor.setPositionalAttribute(60, 4, '#31');
    };
    expect(await exportVisible({ hidden: [30] }, model(), moved)).toEqual({ products: [31, 40, 41, 42, 43], adheres: { 31: [40, 41] } });
    expect(await exportVisible({ isolated: [31] }, model(), moved)).toEqual({ products: [31, 40, 41], adheres: { 31: [40, 41] } });
  });

  it('hides through a relation that names one feature without a SET, and does not bring the feature in', async () => {
    const bare = model(`#60=IFCRELADHERESTOELEMENT(${guid(60)},$,$,$,#30,#40);`);
    expect((await exportVisible({ hidden: [30] }, bare)).products).toEqual([31, 41, 42, 43]);
    expect((await exportVisible({ isolated: [30] }, bare)).products).toEqual([30]);
  });
});

describe('surface features in a subset (#14567)', () => {
  const parsed = parseStep(model());
  const subset = (selectors: Parameters<typeof selectSubsetSeeds>[1], from = parsed) =>
    contents(serializeSubset(buildSubset(selectSubsetSeeds(from, selectors), from), from));

  it('brings the features of a selected host, and none of a host left out', () => {
    expect(subset({ products: ['#30'] })).toEqual({ products: [30, 40, 41], adheres: { 30: [40, 41] } });
    expect(subset({ products: ['#31'] })).toEqual({ products: [31, 42], adheres: { 31: [42] } });
  });

  it('selects the features of a storey with their hosts', () => {
    expect([...selectSubsetSeeds(parsed, { storeys: ['A'] })].sort((a, b) => a - b)).toEqual([10, 30, 40, 41]);
    expect(subset({ storeys: ['B'] })).toEqual({ products: [31, 42], adheres: { 31: [42] } });
  });

  it('leaves out a feature the file does not define', () => {
    const missing = parseStep(model(`#60=IFCRELADHERESTOELEMENT(${guid(60)},$,$,$,#30,(#40,#999));`));
    expect(subset({ products: ['#30'] }, missing)).toEqual({ products: [30, 40], adheres: { 30: [40] } });
  });

  it.each([
    ['only a missing feature', 'IFCRELADHERESTOELEMENT', '(#999)'],
    ['no feature', 'IFCRELADHERESTOELEMENT', '()'],
    ['a missing opening', 'IFCRELVOIDSELEMENT', '#999'],
  ])('leaves out a relation that names %s', (_, type, features) => {
    const empty = parseStep(model(`#60=${type}(${guid(60)},$,$,$,#30,${features});`));
    const { keep } = buildSubset(selectSubsetSeeds(empty, { products: ['#30'] }), empty);
    expect(keep.has(30)).toBe(true);
    expect(keep.has(60)).toBe(false);
    expect(subset({ products: ['#30'] }, empty)).toEqual({ products: [30], adheres: {} });
  });
});
