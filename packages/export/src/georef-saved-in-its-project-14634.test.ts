/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: a georeference saved into a file with several projects is written, and reads back, in the length unit of the
 * project it belongs to. The Rust twin is `step_log_georef_saved_in_its_project_14634.rs`.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractGeoreferenceCandidatesOnDemand, extractPropertiesOnDemand, type IfcDataStore, type MapConversion } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

type Unit = 'm' | 'mm';
const METRES: Record<Unit, number> = { m: 1, mm: 0.001 };
const ORDERS: ReadonlyArray<readonly [Unit, Unit]> = [['m', 'mm'], ['mm', 'm']];
const num = (value: number) => (Number.isInteger(value) ? `${value}.` : `${value}`);

interface Shape {
  a: Unit;
  /** `null`: project B declares no length unit, so it is in the first project's. */
  b: Unit | null;
  /** The context of an IfcMapConversion in the file, if any. */
  conversionOn?: '#10' | '#110';
  /** The objects the set is attached to. */
  hosts?: string;
  /** With an ePSet_ProjectedCRS that names metres. */
  crsSet?: boolean;
}

/** Project A (context #10) in `a`, then project B (context #110, site #140) in `b` with an ePSet_MapConversion on its site. */
function file({ a, b, conversionOn, hosts = '#140', crsSet = false }: Shape): string {
  const si = (unit: Unit) => `IFCSIUNIT(*,.LENGTHUNIT.,${unit === 'mm' ? '.MILLI.' : '$'},.METRE.)`;
  const own = METRES[b ?? a];
  const offset = (metres: number) => num(crsSet ? metres : metres / own);
  const lines = [
    `#1=IFCPROJECT('0ProjectA0000000000001',$,'A',$,$,$,$,(#10),#2);`,
    '#2=IFCUNITASSIGNMENT((#3));', `#3=${si(a)};`,
    `#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);`,
    '#11=IFCAXIS2PLACEMENT3D(#12,$,$);', '#12=IFCCARTESIANPOINT((0.,0.,0.));',
    `#40=IFCSITE('0SiteA0000000000000001',$,'Site A',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
    `#41=IFCRELAGGREGATES('0AggregatesA000000001',$,$,$,#1,(#40));`,
    `#101=IFCPROJECT('0ProjectB0000000000001',$,'B',$,$,$,$,(#110),${b ? '#102' : '$'});`,
    ...(b ? ['#102=IFCUNITASSIGNMENT((#103));', `#103=${si(b)};`] : []),
    `#110=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);`,
    `#140=IFCSITE('0SiteB0000000000000001',$,'Site B',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
    `#141=IFCRELAGGREGATES('0AggregatesB000000001',$,$,$,#101,(#140));`,
    // In no project: it says nothing about whose set it carries.
    `#142=IFCBUILDINGELEMENTPROXY('0Orphan000000000000001',$,'Orphan',$,$,$,$,$,$);`,
    `#150=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(${offset(2600000)}),$);`,
    `#151=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(${offset(1200000)}),$);`,
    `#152=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(${offset(400)}),$);`,
    `#153=IFCPROPERTYSINGLEVALUE('Scale',$,IFCREAL(${num(crsSet ? own : 1)}),$);`,
    `#154=IFCPROPERTYSET('0ConversionB000000001',$,'ePSet_MapConversion',$,(#150,#151,#152,#153));`,
    `#155=IFCRELDEFINESBYPROPERTIES('0ConversionRelB000001',$,$,$,(${hosts}),#154);`,
  ];
  if (crsSet) lines.push(
    `#160=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);`, `#161=IFCPROPERTYSINGLEVALUE('MapUnit',$,IFCLABEL('METRE'),$);`,
    `#162=IFCPROPERTYSET('0ProjectedCrsB0000001',$,'ePSet_ProjectedCRS',$,(#160,#161));`,
    `#163=IFCRELDEFINESBYPROPERTIES('0ProjectedRelB0000001',$,$,$,(#140),#162);`,
  );
  if (conversionOn) {
    const local = conversionOn === '#10' ? METRES[a] : own;
    lines.push(
      `#130=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#131);`, '#131=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      `#132=IFCMAPCONVERSION(${conversionOn},#130,2600000.,1200000.,400.,$,$,${num(local)});`,
    );
  }
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);

type Edits = NonNullable<Parameters<StepExporter['export']>[0]['georefMutations']>;

async function save(text: string, georefMutations: Edits, edit: (view: MutablePropertyView) => void = () => {}): Promise<{ text: string; warnings: readonly string[] }> {
  const store = await parse(text);
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor((id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId));
  edit(view);
  const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, georefMutations });
  return { text: new TextDecoder().decode(content), warnings: stats.georeferencingWarnings ?? [] };
}

/** Offsets in metres, and metres on the map per metre of the model, of an operation in the local unit `local`. */
function place(mc: MapConversion, mapUnit: number | undefined, local: number): number[] {
  const unit = mapUnit ?? local;
  return [mc.eastings * unit, mc.northings * unit, mc.orthogonalHeight * unit, ((mc.scale ?? 1) * unit) / local].map((v) => Number(v.toFixed(6)));
}

/** Where the saved file's IfcMapConversion and its property set place the model, each in the unit of its own project. */
async function reread(text: string, conversionUnit: number, setUnit: number): Promise<{ conversion: number[]; set: number[] }> {
  const { entities, ePSetMapConversion } = extractGeoreferenceCandidatesOnDemand(await parse(text))!;
  return {
    conversion: place(entities!.mapConversion!, entities!.projectedCRS?.mapUnitScale, conversionUnit),
    set: place(ePSetMapConversion!.mapConversion!, ePSetMapConversion!.projectedCRS?.mapUnitScale, setUnit),
  };
}

/** What the viewer sends for a file that has property sets only: a whole IfcProjectedCRS and IfcMapConversion, for B's unit. */
const whole = (own: number): Edits => ({
  projectedCRS: { name: 'EPSG:2056', mapUnit: 'METRE' },
  mapConversion: { eastings: 2600010, northings: 1200020, orthogonalHeight: 430, scale: own },
});
const EDITED = [2600010, 1200020, 430, 1];

describe('a georeference saved into a file with several projects (#14634)', () => {
  it.each(ORDERS)('property sets only, %s then %s: the new map conversion and the set both belong to the second project', async (a, b) => {
    for (const hosts of ['#140', '#142,#140', '#101']) for (const crsSet of [false, true]) {
      const saved = await save(file({ a, b, hosts, crsSet }), whole(METRES[b]));
      expect(saved.warnings).toEqual([]);
      expect(saved.text).toMatch(/=IFCMAPCONVERSION\(#110,/);
      expect(await reread(saved.text, METRES[b], METRES[b])).toEqual({ conversion: EDITED, set: EDITED });
    }
  });

  it.each(ORDERS)('a map conversion of the first project beside a set of the second, %s then %s: both say the same place', async (a, b) => {
    for (const crsSet of [false, true]) {
      const saved = await save(file({ a, b, conversionOn: '#10', crsSet }), { mapConversion: { eastings: 2600010, northings: 1200020, orthogonalHeight: 430 } });
      expect(saved.warnings).toEqual([]);
      expect(await reread(saved.text, METRES[a], METRES[b])).toEqual({ conversion: EDITED, set: EDITED });
    }
  });

  it.each(ORDERS)('a set in each project, %s then %s: each says the place in its own unit', async (a, b) => {
    // B's plain set, which readers prefer, and A's scaled set, which alone names the FactorX both readers leave to it.
    const scaled = [
      `#50=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(${num(2600000 / METRES[a])}),$);`, `#51=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(${num(400 / METRES[a])}),$);`,
      `#54=IFCPROPERTYSET('0ConversionA000000001',$,'ePSet_MapConversionScaled',$,(#50,#51));`, `#55=IFCRELDEFINESBYPROPERTIES('0ConversionRelA000001',$,$,$,(#40),#54);`,
    ].join('\n');
    const text = file({ a, b }).replace('#101=IFCPROJECT', `${scaled}\n#101=IFCPROJECT`).replace('(#150,#151,#152,#153)', '(#150,#151,#153)').replace(/#152=[^\n]*\n/, '');
    const saved = await save(text, whole(METRES[b]));
    expect(saved.warnings).toEqual([]);
    // The height is added to B's set, since A's cannot complete it.
    expect(await reread(saved.text, METRES[b], METRES[b])).toEqual({ conversion: EDITED, set: EDITED });
    const values = (id: number) => Object.fromEntries([...new RegExp(`#${id}=IFCPROPERTYSET\\([^;]*\\(([^)]*)\\)\\);`).exec(saved.text)![1].split(',')]
      .map((ref) => new RegExp(`${ref}=IFCPROPERTYSINGLEVALUE\\('(\\w+)',\\$,IFC\\w+\\(([^)]*)\\)`).exec(saved.text)!).map(([, name, value]) => [name, Number(value)]));
    expect(values(54)).toEqual({ Eastings: 2600010 / METRES[a], OrthogonalHeight: 430 / METRES[a] });
  });

  it.each(ORDERS)('a set on a site this session moved to the first project, %s then %s: the set is in the unit of that one', async (a, b) => {
    const moves: Array<(view: MutablePropertyView) => void> = [
      (view) => view.setPositionalAttribute(141, 4, '#1'),
      (view) => { view.setPositionalAttribute(41, 5, ['#40', '#140']); view.deleteEntity(141); },
    ];
    for (const move of moves) for (const crsSet of [false, true]) {
      const saved = await save(file({ a, b, conversionOn: '#10', crsSet }), { mapConversion: { eastings: 2600010, northings: 1200020, orthogonalHeight: 430, scale: METRES[a] } }, move);
      expect(saved.warnings).toEqual([]);
      expect(await reread(saved.text, METRES[a], METRES[a])).toEqual({ conversion: EDITED, set: EDITED });
    }
  });

  // The viewer states every value, Scale included, in the unit of the project the opened file names (its store does not
  // change), so a moved site must not take the new map conversion with it.
  it.each(ORDERS)('sets only, on a site this session moved to the first project, %s then %s: the values stay with the second', async (a, b) => {
    for (const crsSet of [false, true]) {
      const saved = await save(file({ a, b, crsSet }), whole(METRES[b]), (view) => view.setPositionalAttribute(141, 4, '#1'));
      expect(saved.warnings).toEqual([]);
      expect(saved.text).toMatch(/=IFCMAPCONVERSION\(#110,/);
      // The set went with its site, and is stated in the unit it is now read in.
      expect(await reread(saved.text, METRES[b], METRES[a])).toEqual({ conversion: EDITED, set: EDITED });
    }
  });

  it.each(ORDERS)('a project this session deleted, %s then %s: the values stay in its unit or are not written', async (a, b) => {
    const drop = (...ids: number[]) => (view: MutablePropertyView) => { for (const id of ids) view.deleteEntity(id); };
    const second = await save(file({ a, b }), whole(METRES[b]), drop(1));
    expect(second.warnings).toEqual([]);
    expect(await reread(second.text, METRES[b], METRES[b])).toEqual({ conversion: EDITED, set: EDITED });
    // The values are in the unit of the deleted project: with its contexts left behind, with them gone, and for a georeference of its own.
    const bare = file({ a, b }).replace(/#15[45]=[^\n]*\n/g, '');
    for (const [text, scale, edit] of [[bare, a, drop(1)], [bare, a, drop(1, 10)], [file({ a, b }), b, drop(101)]] as const) {
      const saved = await save(text, whole(METRES[scale]), edit);
      expect(saved.text).not.toContain('IFCMAPCONVERSION(');
      expect(saved.warnings.join()).toContain('an IfcProject this session deleted');
    }
    // A project in the same unit, or in none of its own beside metres, takes them as before.
    for (const other of a === 'm' ? [a, null] : [a]) {
      const saved = await save(file({ a, b: other }).replace(/#15[45]=[^\n]*\n/g, ''), whole(METRES[a]), drop(1));
      expect(saved.warnings).toEqual([]);
      expect(saved.text).toContain('IFCMAPCONVERSION(#10,');
    }
  });

  it.each(ORDERS)('contexts this session exchanged between the projects, %s then %s: the one the second project has now', async (a, b) => {
    const swap = (view: MutablePropertyView) => { view.setPositionalAttribute(1, 7, ['#110']); view.setPositionalAttribute(101, 7, ['#10']); };
    const saved = await save(file({ a, b }), whole(METRES[b]), swap);
    expect(saved.warnings).toEqual([]);
    expect(saved.text).toMatch(/=IFCMAPCONVERSION\(#10,/);
    expect(await reread(saved.text, METRES[b], METRES[b])).toEqual({ conversion: EDITED, set: EDITED });
    // No georeference yet: the values are in the unit of the first project, which now has the other context.
    const bare = file({ a, b }).replace(/#15[45]=[^\n]*\n/g, '');
    const first = await save(bare, whole(METRES[a]), swap);
    expect(first.text).toMatch(/=IFCMAPCONVERSION\(#110,/);
  });

  it.each(ORDERS)('a set named in an IfcPropertySetDefinitionSet, %s then %s: as one named alone', async (a, b) => {
    for (const definitions of ['IFCPROPERTYSETDEFINITIONSET((#154))', 'IFCPROPERTYSETDEFINITIONSET((#170,#154))', '(#170,#154)']) {
      const named = (shape: Shape) => file(shape).replace('(#140),#154);', `(#140),${definitions});\n#170=IFCPROPERTYSET('0OtherB000000000000001',$,'Pset_Other',$,(#153));`);
      const beside = await save(named({ a, b, conversionOn: '#10' }), { mapConversion: { eastings: 2600010, northings: 1200020, orthogonalHeight: 430 } });
      expect(beside.warnings).toEqual([]);
      expect(await reread(beside.text, METRES[a], METRES[b]), definitions).toEqual({ conversion: EDITED, set: EDITED });
      const only = await save(named({ a, b }), whole(METRES[b]));
      expect(only.text, definitions).toMatch(/=IFCMAPCONVERSION\(#110,/);
      expect(await reread(only.text, METRES[b], METRES[b]), definitions).toEqual({ conversion: EDITED, set: EDITED });
    }
  });

  it('a set whose relationship names it with leading zeros is still the set of its project', async () => {
    const text = file({ a: 'm', b: 'mm', conversionOn: '#10' }).replace('(#140),#154);', '(#140),#000154);');
    // And one that is #0.
    for (const named of [text, text.replace('#154=', '#0=').replace('#000154', '#0')]) {
      const saved = await save(named, { mapConversion: { eastings: 2600010, northings: 1200020, orthogonalHeight: 430 } });
      expect(await reread(saved.text, METRES.m, METRES.mm)).toEqual({ conversion: EDITED, set: EDITED });
    }
  });

  it('a second project that declares no length unit is saved in the first project one', async () => {
    const saved = await save(file({ a: 'mm', b: null, conversionOn: '#110' }), { mapConversion: { eastings: 2600010, northings: 1200020, orthogonalHeight: 430 } });
    expect(saved.warnings).toEqual([]);
    expect(await reread(saved.text, METRES.mm, METRES.mm)).toEqual({ conversion: EDITED, set: EDITED });
  });

  it('projects in the same unit are saved as before: on the first context', async () => {
    for (const unit of ['m', 'mm'] as const) {
      const saved = await save(file({ a: unit, b: unit }), whole(METRES[unit]));
      expect(saved.text).toMatch(/=IFCMAPCONVERSION\(#10,/);
      expect(await reread(saved.text, METRES[unit], METRES[unit])).toEqual({ conversion: EDITED, set: EDITED });
    }
  });

  it('a second project without a context of its own gets no map conversion on the first project one', async () => {
    const text = file({ a: 'm', b: 'mm' }).replace('(#110),#102', '$,#102').replace(/#110=[^\n]*\n/, '');
    const saved = await save(text, whole(METRES.mm));
    expect(saved.text).not.toContain('IFCMAPCONVERSION(');
    // There is a context, of the other project: the reason is its unit.
    expect(saved.warnings.join()).toContain('differs from that of the georeference');
    const without = await save(text.replace('(#10),#2', '$,#2').replace(/#10=[^\n]*\n/, ''), whole(METRES.mm));
    expect(without.warnings.join()).toContain('no IfcGeometricRepresentationContext is available');
    // No georeference yet, and only the second project has a context.
    const bare = file({ a: 'm', b: 'mm' }).replace(/#15[45]=[^\n]*\n/g, '').replace('(#10),#2', '$,#2').replace(/#10=[^\n]*\n/, '');
    const first = await save(bare, whole(METRES.m));
    expect(first.text).not.toContain('IFCMAPCONVERSION(');
    expect(first.warnings.join()).toContain('differs from that of the georeference');
  });
});
