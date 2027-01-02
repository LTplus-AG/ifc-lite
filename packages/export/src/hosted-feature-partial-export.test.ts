/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14627: the visible-only IFCX export judged every entity on its own, and the
 * anonymized extract knew openings only. Both now keep a host together with its
 * openings, projections and surface features, as the visible-only IFC export does.
 */

import { describe, expect, it } from 'vitest';
import { stepString } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { EMPTY_SOURCE_BYTES, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { exportAnonymizedSubset } from './anonymize-export.js';
import type { RelatedEntityOptions } from './anonymize-types.js';
import { Ifc5Exporter, type Ifc5ExportOptions } from './ifc5-exporter.js';
import { MergedExporter } from './merged-exporter.js';
import { collectRelatedEntities } from './related-entities.js';
import { StepExporter } from './step-exporter.js';

const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;

/**
 * Wall #30 has the opening #40, the projection #41 and the surface features #42
 * and #43. Wall #31 has the projection #44. Every product is contained in the
 * storey, so the tree filter of the IFCX export keeps them all.
 */
const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,$,$);
#10=IFCBUILDINGSTOREY(${guid(10)},$,'S',$,$,$,$,$,$,0.);
#12=IFCRELAGGREGATES(${guid(12)},$,$,$,#1,(#10));
#30=IFCWALL(${guid(30)},$,'30',$,$,$,$,$,$);
#31=IFCWALL(${guid(31)},$,'31',$,$,$,$,$,$);
#40=IFCOPENINGELEMENT(${guid(40)},$,'40',$,$,$,$,$,$);
#41=IFCPROJECTIONELEMENT(${guid(41)},$,'41',$,$,$,$,$,$);
#42=IFCSURFACEFEATURE(${guid(42)},$,'42',$,$,$,$,$,$);
#43=IFCSURFACEFEATURE(${guid(43)},$,'43',$,$,$,$,$,$);
#44=IFCPROJECTIONELEMENT(${guid(44)},$,'44',$,$,$,$,$,$);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(50)},$,$,$,(#30,#31,#40,#41,#42,#43,#44),#10);
#60=IFCRELVOIDSELEMENT(${guid(60)},$,$,$,#30,#40);
#61=IFCRELPROJECTSELEMENT(${guid(61)},$,$,$,#30,#41);
#62=IFCRELADHERESTOELEMENT(${guid(62)},$,$,$,#30,(#42,#43));
#63=IFCRELPROJECTSELEMENT(${guid(63)},$,$,$,#31,#44);
ENDSEC;
END-ISO-10303-21;
`;

const parse = (): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(MODEL).buffer as ArrayBuffer, { disableWorkerScan: true });

type Visibility = { hidden?: number[]; isolated?: number[] };
const visibleOnly = ({ hidden = [], isolated }: Visibility) => ({
  visibleOnly: true, hiddenEntityIds: new Set(hidden), isolatedEntityIds: isolated ? new Set(isolated) : null,
});

/** What an IFCX export writes, by the express id each product carries as its name, and what it names as left out. */
function ifcxExport(store: IfcDataStore, visibility: Visibility, view?: MutablePropertyView, more: Ifc5ExportOptions = {}): { written: number[]; named: number[] } {
  const { content, stats } = new Ifc5Exporter(store, null, view).export({ ...visibleOnly(visibility), ...more });
  const nodes = (JSON.parse(content) as { data: { attributes?: Record<string, unknown> }[] }).data;
  return {
    written: nodes.map((node) => Number(node.attributes?.['bsi::ifc::prop::Name'])).filter((id) => id >= 30).sort((a, b) => a - b),
    named: stats.leftOutElements.map(({ entityId }) => entityId),
  };
}

function stepProducts(store: IfcDataStore, visibility: Visibility): number[] {
  const { content } = new StepExporter(store).export({ schema: 'IFC4X3', ...visibleOnly(visibility) });
  return [...new TextDecoder().decode(content).matchAll(/^#(3\d|4\d)=/gm)].map((match) => Number(match[1])).sort((a, b) => a - b);
}

/**
 * The products of the IFC export, and the openings the IFCX export names. It never writes an opening among its
 * elements (#14869), so it names one that the IFC file has, and one that was selected and went out with its host.
 */
const CASES: [string, Visibility, number[], number[]][] = [
  ['an isolated host brings its features', { isolated: [1, 10, 30] }, [30, 40, 41, 42, 43], [40]],
  ['a feature hidden itself stays out', { isolated: [1, 10, 30], hidden: [41, 43] }, [30, 40, 42], [40]],
  ['a hidden host takes its features out', { hidden: [30] }, [31, 44], []],
  ['a hidden host takes them out of an isolation too', { isolated: [1, 10, 30, 31, 40, 42], hidden: [30] }, [31, 44], [40, 42]],
  ['a feature isolated without its host stays out', { isolated: [1, 10, 31, 42] }, [31, 44], [42]],
  ['a projection isolated without its host stays out', { isolated: [1, 10, 31, 41] }, [31, 44], [41]],
  ['an opening isolated without its host stays out', { isolated: [1, 10, 31, 40] }, [31, 44], [40]],
  ['a hidden feature does not hide its host', { hidden: [40, 44] }, [30, 31, 41, 42, 43], []],
];

describe('hosted features in a visible-only IFCX export (#14627)', () => {
  const withoutOpening = (products: number[]) => products.filter((id) => id !== 40);

  it.each(CASES)('%s, as in the IFC export', async (_name, visibility, products, named) => {
    const store = await parse();
    expect(stepProducts(store, visibility)).toEqual(products);
    expect(ifcxExport(store, visibility)).toEqual({ written: withoutOpening(products), named });
    // With all entities the file has the openings as well, so only one that is not in it is named.
    expect(ifcxExport(store, visibility, undefined, { onlyTreeEntities: false }))
      .toEqual({ written: products, named: named.filter((id) => !products.includes(id)) });
  });

  it.each(CASES)('%s in a store without source bytes', async (_name, visibility, products, named) => {
    const store = { ...await parse(), source: EMPTY_SOURCE_BYTES };
    expect(ifcxExport(store, visibility)).toEqual({ written: withoutOpening(products), named });
  });

  it.each([[30, true], [31, true], [40, false], [41, true], [42, true]])('a changes-only file has the edited #%i and nothing of its host or features', async (id, isWritten) => {
    const store = await parse();
    const view = new MutablePropertyView(null, 'm');
    view.setAttribute(id, 'Description', 'edited');
    expect(ifcxExport(store, { isolated: [id] }, view, { changesOnly: true })).toEqual(isWritten ? { written: [id], named: [] } : { written: [], named: [id] });
  });

  it('reads a relation of the session, unless the export leaves the edits out', async () => {
    const store = await parse();
    const view = new MutablePropertyView(null, 'm');
    new StoreEditor(store, view).setPositionalAttribute(63, 4, '#30');
    expect(ifcxExport(store, { hidden: [30] }, view).written).toEqual([31]);
    expect(ifcxExport(store, { hidden: [30] }, view, { applyMutations: false }).written).toEqual([31, 44]);
  });
});

describe('hosted features in an anonymized extract (#14627)', () => {
  const related = async (seeds: number[], options?: RelatedEntityOptions) => {
    const { all, groups } = collectRelatedEntities(await parse(), seeds, options);
    return {
      products: [...all].filter((id) => id >= 30 && id < 50).sort((a, b) => a - b),
      relations: [...all].filter((id) => id >= 60).sort((a, b) => a - b),
      roles: groups.filter((group) => group.relationshipIds.some((id) => id >= 60)).map((group) => `${group.relationship} (${group.role})`),
    };
  };

  it('follows a host to its features', async () => {
    expect(await related([30])).toEqual({
      products: [30, 40, 41, 42, 43], relations: [60, 61, 62],
      roles: expect.arrayContaining(['IfcRelProjectsElement (projection)', 'IfcRelAdheresToElement (surface feature)']),
    });
  });

  it('follows a feature to its host', async () => {
    expect((await related([44])).products).toEqual([31, 44]);
    expect(await related([42], { IfcRelVoidsElement: false, IfcRelProjectsElement: false })).toEqual({
      products: [30, 42, 43], relations: [62],
      roles: ['IfcRelAdheresToElement (host)', 'IfcRelAdheresToElement (surface feature)'],
    });
  });

  it('leaves out the relationship that is switched off, and only that one', async () => {
    expect((await related([30], { IfcRelProjectsElement: false })).products).toEqual([30, 40, 42, 43]);
    expect((await related([30], { IfcRelAdheresToElement: false })).products).toEqual([30, 40, 41]);
    expect((await related([30], { IfcRelVoidsElement: false })).products).toEqual([30, 41, 42, 43]);
  });

  it('writes the features and their relationships into the file', async () => {
    const store = await parse();
    const step = new TextDecoder().decode(exportAnonymizedSubset(store, collectRelatedEntities(store, [30]).all).content);
    const count = (type: string) => step.match(new RegExp(`=\\s*${type}\\(`, 'g'))?.length ?? 0;
    expect(['IFCWALL', 'IFCOPENINGELEMENT', 'IFCPROJECTIONELEMENT', 'IFCSURFACEFEATURE', 'IFCRELPROJECTSELEMENT', 'IFCRELADHERESTOELEMENT']
      .map(count)).toEqual([1, 1, 1, 2, 1, 1]);
  });
});

describe('reporting selected hosted features omitted with their host (#15096)', () => {
  it('names selected opening, projection, and surface feature when their host is not isolated', async () => {
    const store = await parse();
    const visibility = visibleOnly({ isolated: [1, 10, 31, 40, 41, 42] });

    const step = new StepExporter(store).export({ schema: 'IFC4X3', ...visibility });
    expect(step.stats.warnings).toEqual([
      "IfcOpeningElement #40 '40' was left out of the export because its host element is not in the export.",
      "IfcProjectionElement #41 '41' was left out of the export because its host element is not in the export.",
      "IfcSurfaceFeature #42 '42' was left out of the export because its host element is not in the export.",
    ]);

    const ifcx = new Ifc5Exporter(store).export(visibility);
    expect(ifcx.stats.leftOutElements).toEqual([
      { entityId: 40, type: 'IFCOPENINGELEMENT', name: '40', reason: 'host-excluded' },
      { entityId: 41, type: 'IFCPROJECTIONELEMENT', name: '41', reason: 'host-excluded' },
      { entityId: 42, type: 'IFCSURFACEFEATURE', name: '42', reason: 'host-excluded' },
    ]);

    const merged = await new MergedExporter([{ id: 'm1', name: 'Model A', dataStore: store }]).exportAsync({
      schema: 'IFC4X3',
      visibleOnly: true,
      isolatedEntityIdsByModel: new Map([['m1', new Set([1, 10, 31, 40, 41, 42])]]),
    });
    expect(merged.stats.warnings).toEqual([
      "Model A: IfcOpeningElement #40 '40' was left out of the export because its host element is not in the export.",
      "Model A: IfcProjectionElement #41 '41' was left out of the export because its host element is not in the export.",
      "Model A: IfcSurfaceFeature #42 '42' was left out of the export because its host element is not in the export.",
    ]);
  });

  it('names selected features when their host is hidden, and omits unselected or self-hidden features', async () => {
    const store = await parse();
    // #40 and #42 are selected while host #30 is hidden; #41 is unselected, #43 is hidden itself.
    const visibility = visibleOnly({ isolated: [1, 10, 30, 31, 40, 42, 43], hidden: [30, 43] });

    const step = new StepExporter(store).export({ schema: 'IFC4X3', ...visibility });
    expect(step.stats.warnings).toEqual([
      "IfcOpeningElement #40 '40' was left out of the export because its host element is not in the export.",
      "IfcSurfaceFeature #42 '42' was left out of the export because its host element is not in the export.",
    ]);

    const ifcx = new Ifc5Exporter(store).export(visibility);
    expect(ifcx.stats.leftOutElements).toEqual([
      { entityId: 40, type: 'IFCOPENINGELEMENT', name: '40', reason: 'host-excluded' },
      { entityId: 42, type: 'IFCSURFACEFEATURE', name: '42', reason: 'host-excluded' },
    ]);
  });

  it('says nothing for features that were not selected themselves or whose host is visible', async () => {
    const store = await parse();
    // Host #30 hidden without isolation: features #40-#43 were not selected.
    expect(new StepExporter(store).export({ schema: 'IFC4X3', ...visibleOnly({ hidden: [30] }) }).stats.warnings).toEqual([]);
    expect(new Ifc5Exporter(store).export(visibleOnly({ hidden: [30] })).stats.leftOutElements).toEqual([]);

    // Host #30 isolated and visible: STEP emits no warnings; IFCX reports only the opening with reason 'opening'.
    expect(new StepExporter(store).export({ schema: 'IFC4X3', ...visibleOnly({ isolated: [1, 10, 30] }) }).stats.warnings).toEqual([]);
    expect(new Ifc5Exporter(store).export(visibleOnly({ isolated: [1, 10, 30] })).stats.leftOutElements).toEqual([
      { entityId: 40, type: 'IFCOPENINGELEMENT', name: '40', reason: 'opening' },
    ]);
  });

  it('uses exporter Name precedence for positional slot-2 edits, clears, competing edits and newly created features (#15096)', async () => {
    const store = await parse();
    const view = new MutablePropertyView(store.properties, 'm');
    const editor = new StoreEditor(store, view);

    // Existing #40: positional rename overrides original file Name.
    editor.setPositionalAttribute(40, 2, 'Positional Opening');
    // Existing #41: competing named + positional edits -> positional at slot 2 wins.
    editor.setAttribute(41, 'Name', 'Named Projection');
    editor.setPositionalAttribute(41, 2, 'Positional Projection');
    // Existing #42: competing named edit cleared by positional null -> no name in warning.
    editor.setAttribute(42, 'Name', 'Named Marking');
    editor.setPositionalAttribute(42, 2, null);
    // Existing #43: cleared by positional '$' -> no name in warning.
    editor.setPositionalAttribute(43, 2, '$');

    // Newly created hosted features on hidden/excluded host #30:
    const rawGuid = (id: number) => String(id).padStart(22, '0');
    const createdPos = editor.addEntity('IfcSurfaceFeature', [rawGuid(90), '$', null, '$', '$', '$', '$', '$', '$']).expressId;
    editor.addEntity('IfcRelAdheresToElement', [rawGuid(91), '$', '$', '$', '#30', [`#${createdPos}`]]);
    editor.setPositionalAttribute(createdPos, 2, 'Created Positional');

    const createdCompeting = editor.addEntity('IfcProjectionElement', [rawGuid(92), '$', 'Authored', '$', '$', '$', '$', '$', '$']).expressId;
    editor.addEntity('IfcRelProjectsElement', [rawGuid(93), '$', '$', '$', '#30', `#${createdCompeting}`]);
    editor.setAttribute(createdCompeting, 'Name', 'Created Named');
    editor.setPositionalAttribute(createdCompeting, 2, 'Created Winner');

    const createdCleared = editor.addEntity('IfcSurfaceFeature', [rawGuid(94), '$', 'Authored Clear', '$', '$', '$', '$', '$', '$']).expressId;
    editor.addEntity('IfcRelAdheresToElement', [rawGuid(95), '$', '$', '$', '#30', [`#${createdCleared}`]]);
    editor.setAttribute(createdCleared, 'Name', 'Named Before Clear');
    editor.setPositionalAttribute(createdCleared, 2, null);

    const visibility = visibleOnly({
      isolated: [1, 10, 31, 40, 41, 42, 43, createdPos, createdCompeting, createdCleared],
    });
    const step = new StepExporter(store, view).export({ schema: 'IFC4X3', ...visibility });
    expect(step.stats.warnings).toEqual([
      "IfcOpeningElement #40 'Positional Opening' was left out of the export because its host element is not in the export.",
      "IfcProjectionElement #41 'Positional Projection' was left out of the export because its host element is not in the export.",
      'IfcSurfaceFeature #42 was left out of the export because its host element is not in the export.',
      'IfcSurfaceFeature #43 was left out of the export because its host element is not in the export.',
      `IfcSurfaceFeature #${createdPos} 'Created Positional' was left out of the export because its host element is not in the export.`,
      `IfcProjectionElement #${createdCompeting} 'Created Winner' was left out of the export because its host element is not in the export.`,
      `IfcSurfaceFeature #${createdCleared} was left out of the export because its host element is not in the export.`,
    ]);

    const ifcx = new Ifc5Exporter(store, null, view).export(visibility);
    expect(ifcx.stats.leftOutElements).toEqual([
      { entityId: 40, type: 'IFCOPENINGELEMENT', name: 'Positional Opening', reason: 'host-excluded' },
      { entityId: 41, type: 'IFCPROJECTIONELEMENT', name: 'Positional Projection', reason: 'host-excluded' },
      { entityId: 42, type: 'IFCSURFACEFEATURE', name: '', reason: 'host-excluded' },
      { entityId: 43, type: 'IFCSURFACEFEATURE', name: '', reason: 'host-excluded' },
      { entityId: createdPos, type: 'IFCSURFACEFEATURE', name: 'Created Positional', reason: 'host-excluded' },
      { entityId: createdCompeting, type: 'IFCPROJECTIONELEMENT', name: 'Created Winner', reason: 'host-excluded' },
      { entityId: createdCleared, type: 'IFCSURFACEFEATURE', name: '', reason: 'host-excluded' },
    ]);
  });

  it('keeps token-like { literal } names in excluded-feature warnings and IFCX reports (#14568)', async () => {
    const store = await parse();
    const view = new MutablePropertyView(store.properties, 'm');
    const editor = new StoreEditor(store, view);
    const rawGuid = (id: number) => String(id).padStart(22, '0');

    const createdHash = editor.addEntity('IfcOpeningElement', [rawGuid(96), '$', stepString('#12'), '$', '$', '$', '$', '$', '$']).expressId;
    editor.addEntity('IfcRelVoidsElement', [rawGuid(97), '$', '$', '$', '#30', `#${createdHash}`]);

    const createdDollar = editor.addEntity('IfcOpeningElement', [rawGuid(98), '$', stepString('$'), '$', '$', '$', '$', '$', '$']).expressId;
    editor.addEntity('IfcRelVoidsElement', [rawGuid(99), '$', '$', '$', '#30', `#${createdDollar}`]);

    editor.setPositionalAttribute(40, 2, stepString('.A.'));

    const visibility = visibleOnly({ isolated: [1, 10, 31, 40, createdHash, createdDollar] });
    const step = new StepExporter(store, view).export({ schema: 'IFC4X3', ...visibility });
    expect(step.stats.warnings).toEqual([
      "IfcOpeningElement #40 '.A.' was left out of the export because its host element is not in the export.",
      `IfcOpeningElement #${createdHash} '#12' was left out of the export because its host element is not in the export.`,
      `IfcOpeningElement #${createdDollar} '$' was left out of the export because its host element is not in the export.`,
    ]);

    const ifcx = new Ifc5Exporter(store, null, view).export(visibility);
    expect(ifcx.stats.leftOutElements).toEqual([
      { entityId: 40, type: 'IFCOPENINGELEMENT', name: '.A.', reason: 'host-excluded' },
      { entityId: createdHash, type: 'IFCOPENINGELEMENT', name: '#12', reason: 'host-excluded' },
      { entityId: createdDollar, type: 'IFCOPENINGELEMENT', name: '$', reason: 'host-excluded' },
    ]);
  });
});
