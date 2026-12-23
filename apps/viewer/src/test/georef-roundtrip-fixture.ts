/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Small IFC models for georeference round trips: edit in the store, export
 * through the viewer's STEP path, reopen, and compare where one known point
 * lands on the map. The point is the origin of the proxy `PROXY`, placed under
 * a moved and turned IfcSite, so its project position is composed, not read.
 */

import assert from 'node:assert/strict';
import { IfcParser, extractGeoreferencingOnDemand, transformToWorld, type IfcDataStore } from '@ifc-lite/parser';
import { ifcToViewerAxes } from '@ifc-lite/geometry/world-frame';
import { exportModelStep } from '@/lib/export/model-step-export';
import { getEffectiveGeoreference, type GeorefMutationDataLike } from '@/lib/geo/effective-georef';
import { viewerPointToProjected, hasUsableMapGeoref } from '@/lib/geo/pick-to-geo';
import { resolveMapUnitToMetreScale } from '@/lib/geo/geo-scale';
import { resolveProductOriginMeters } from '@/lib/geo/product-origin';
import { useViewerStore } from '@/store';

export type Unit = 'mm' | 'm' | 'ft' | 'in';
export type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3_ADD2';
export const METRES: Record<Unit, number> = { mm: 0.001, m: 1, ft: 0.3048, in: 0.0254 };
export const PROXY = 60;

const converted = (name: string, factor: number) => `#3=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${factor}),#4);
#2=IFCCONVERSIONBASEDUNIT(#3,.LENGTHUNIT.,'${name}',#5);`;
const UNIT_RECORDS: Record<Unit, string> = {
  mm: '#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
  m: '#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  ft: converted('FOOT', 0.3048),
  in: converted('INCH', 0.0254),
};

const real = (n: number) => (Number.isInteger(n) ? `${n}.` : String(n));

/**
 * The site sits at (30, 40, 2) m turned 90°, the proxy at (12.5, 7.25, 3) m in
 * it: project position (22.75, 52.5, 5) m, plus `at` (metres).
 */
export function model({ schema = 'IFC4', unit = 'm', georef = '', trueNorth = '$', at = [0, 0, 0] }: {
  schema?: Schema; unit?: Unit; georef?: string; trueNorth?: string; at?: [number, number, number];
} = {}): string {
  const point = (x: number, y: number, z: number) =>
    `IFCCARTESIANPOINT((${[x, y, z].map((v) => real(Number((v / METRES[unit]).toFixed(9)))).join(',')}))`;
  const proxyTail = schema === 'IFC2X3' ? '.ELEMENT.' : '.NOTDEFINED.';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'Project',$,$,$,$,(#19,#20),#30);
${UNIT_RECORDS[unit]}
#19=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-05,#25,$);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,${trueNorth === '$' ? '$' : '#26'});
#21=IFCAXIS2PLACEMENT3D(#22,#23,#24);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#23=IFCDIRECTION((0.,0.,1.));
#24=IFCDIRECTION((1.,0.,0.));
#25=IFCAXIS2PLACEMENT2D(#27,$);
#26=IFCDIRECTION((${trueNorth === '$' ? '0.,1.' : trueNorth}));
#27=IFCCARTESIANPOINT((0.,0.));
#30=IFCUNITASSIGNMENT((#2));
#41=${point(30 + at[0], 40 + at[1], 2 + at[2])};
#42=IFCDIRECTION((0.,1.,0.));
#43=IFCAXIS2PLACEMENT3D(#41,#23,#42);
#44=IFCLOCALPLACEMENT($,#43);
#45=IFCSITE('0Site00000000000000001',$,'Site',$,$,#44,$,$,.ELEMENT.,$,$,$,$,$);
#46=IFCRELAGGREGATES('0RelA00000000000000001',$,$,$,#1,(#45));
#51=${point(12.5, 7.25, 3)};
#52=IFCAXIS2PLACEMENT3D(#51,$,$);
#53=IFCLOCALPLACEMENT(#44,#52);
#${PROXY}=IFCBUILDINGELEMENTPROXY('0Prox00000000000000001',$,'Proxy',$,$,#53,$,$,${proxyTail});
#61=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelC00000000000000001',$,$,$,(#${PROXY}),#45);
#62=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('caf\\X2\\00E9\\X0\\; keep'),$);
#63=IFCPROPERTYSET('0Pset00000000000000001',$,'Pset_Own',$,(#62));
#64=IFCRELDEFINESBYPROPERTIES('0RelD00000000000000001',$,$,$,(#${PROXY}),#63);
${georef}
ENDSEC;
END-ISO-10303-21;`;
}

/** Project position (metres) of the proxy in {@link model} with `at` left at zero. */
export const LOCAL: [number, number, number] = [30 - 7.25, 40 + 12.5, 2 + 3];

/** `ePSet_MapConversion` / `ePSet_ProjectedCRS` on the site, the IFC2X3 convention. */
export function ePsets(conversion: Record<string, number>, crs: Record<string, string>): string {
  const lines: string[] = [];
  let id = 100;
  const pset = (name: string, guid: string, values: Array<[string, string]>) => {
    const ids = values.map(([key, value]) => { lines.push(`#${id}=IFCPROPERTYSINGLEVALUE('${key}',$,${value},$);`); return `#${id++}`; });
    lines.push(`#${id}=IFCPROPERTYSET('0Ep${guid}0000000000000001',$,'${name}',$,(${ids.join(',')}));`);
    lines.push(`#${id + 1}=IFCRELDEFINESBYPROPERTIES('0Er${guid}0000000000000001',$,$,$,(#45),#${id});`);
    id += 2;
  };
  const lengths = new Set(['Eastings', 'Northings', 'OrthogonalHeight']);
  pset('ePSet_MapConversion', 'MC1', Object.entries(conversion).map(([k, v]) => [k, `${lengths.has(k) ? 'IFCLENGTHMEASURE' : 'IFCREAL'}(${real(v)})`]));
  pset('ePSet_ProjectedCRS', 'CR1', Object.entries(crs).map(([k, v]) => [k, `IFCLABEL('${v}')`]));
  return lines.join('\n');
}

export const parse = (bytes: string | Uint8Array): Promise<IfcDataStore> => {
  const raw = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  return new IfcParser().parseColumnar(raw.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
};

/** Load `stores` as the open models (`editEnabled`), and restore the store after `run`. */
export async function withModels(stores: Record<string, IfcDataStore>, run: () => Promise<void>): Promise<void> {
  const before = useViewerStore.getState();
  useViewerStore.setState({
    models: new Map(Object.entries(stores).map(([id, ifcDataStore]) => [id, { id, name: id, ifcDataStore, schemaVersion: ifcDataStore.schemaVersion }])) as never,
    editEnabled: true, georefMutations: new Map(), undoStacks: new Map(), redoStacks: new Map(), mutationViews: new Map(),
  });
  try { await run(); } finally {
    useViewerStore.setState({
      models: before.models, editEnabled: before.editEnabled, georefMutations: before.georefMutations,
      undoStacks: before.undoStacks, redoStacks: before.redoStacks, mutationViews: before.mutationViews,
    });
  }
}

/** Export model `id` with its pending edits the way the Export dialog does. */
export async function exportText(id: string, store: IfcDataStore, options: { schema?: string; isolated?: Set<number> } = {}): Promise<string> {
  const state = useViewerStore.getState();
  const { content } = await exportModelStep({
    modelId: id, dataStore: store, mutationView: state.getMutationView(id) ?? undefined, scheduleState: null,
    options: {
      schema: (options.schema ?? store.schemaVersion) as never, applyMutations: true, includeGeometry: true,
      georefMutations: state.georefMutations.get(id) as never,
      ...(options.isolated ? { visibleOnly: true, isolatedEntityIds: options.isolated, hiddenEntityIds: new Set<number>() } : {}),
    },
  });
  return typeof content === 'string' ? content : new TextDecoder().decode(content);
}

export type Metres = [number, number, number];

/** Where the viewer puts the proxy: Eastings, Northings, Height in metres. */
export function viewerPosition(store: IfcDataStore, mutations?: GeorefMutationDataLike): Metres {
  const georef = getEffectiveGeoreference(store, undefined, mutations);
  assert.ok(hasUsableMapGeoref(georef), 'the viewer can place the model');
  const local = resolveProductOriginMeters(store, proxyId(store));
  assert.ok(local);
  // The IFC origin is the viewer origin here.
  const p = viewerPointToProjected(ifcToViewerAxes(local), georef, { x: 0, y: 0, z: 0 });
  const unit = resolveMapUnitToMetreScale(georef.projectedCRS.mapUnitScale, georef.lengthUnitScale);
  return [p.eastings * unit, p.northings * unit, p.height * unit];
}

/**
 * Where another tool puts it by the IFC definition: project-unit coordinates
 * times Scale (and factors), turned, plus the offsets, all in the map unit;
 * no allowance for a Scale that does not bridge the units.
 */
export function specPosition(store: IfcDataStore): Metres {
  const georef = extractGeoreferencingOnDemand(store);
  const local = resolveProductOriginMeters(store, proxyId(store));
  assert.ok(georef && local);
  const unit = store.lengthUnitScale ?? 1;
  const world = transformToWorld([local.x / unit, local.y / unit, local.z / unit], georef);
  assert.ok(world);
  // IfcProjectedCRS.MapUnit absent means the project length unit; an ePSet has no MapUnit of its own either.
  const map = georef.projectedCRS?.mapUnitScale ?? unit;
  return [world[0] * map, world[1] * map, world[2] * map];
}

function proxyId(store: IfcDataStore): number {
  // @raw-entity-enumeration-ok the freshly parsed file has no edits yet; the test measures its one proxy
  const id = store.entityIndex.byType.get('IFCBUILDINGELEMENTPROXY')?.[0];
  assert.ok(id, 'the proxy is in the file');
  return id;
}

/** Equal to within 1 mm on every axis. */
export function near(actual: Metres, expected: Metres, message: string): void {
  actual.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) <= 0.001,
    `${message}: ${['E', 'N', 'H'][axis]} is ${value}, expected ${expected[axis]}`));
}

/** Map position (metres) of `local` (metres) under a plain conversion given in metres and degrees. */
export function placed(e: number, n: number, h: number, degrees: number, local: Metres = LOCAL, scale = 1): Metres {
  const a = degrees * Math.PI / 180;
  return [e + scale * (Math.cos(a) * local[0] - Math.sin(a) * local[1]), n + scale * (Math.sin(a) * local[0] + Math.cos(a) * local[1]), h + scale * local[2]];
}

const records = (text: string) => new Map([...text.matchAll(/^#(\d+)\s*=\s*(.*);\s*$/gm)].map((m) => [Number(m[1]), m[2]]));

/** Source records whose bytes the export changed or dropped, and the records it added, by type. */
export function difference(source: string, exported: string): { changed: string[]; added: string[] } {
  const before = records(source);
  const after = records(exported);
  const type = (record: string) => record.slice(0, record.indexOf('('));
  return {
    changed: [...before].filter(([id, record]) => after.get(id) !== record).map(([id, record]) => `#${id} ${type(record)}`),
    added: [...after].filter(([id]) => !before.has(id)).map(([, record]) => type(record)),
  };
}
