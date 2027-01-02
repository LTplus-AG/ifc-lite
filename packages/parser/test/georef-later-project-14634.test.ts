/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: the georeference of a later project is read with that project's
 * units. Each project states the same map position: a reader that takes the
 * first project's length unit puts the model a thousand times off in size, and
 * an IFC2X3 property-set offset a thousand times off in place.
 */

import { describe, expect, it, vi } from 'vitest';
import { extractGeoreferenceCandidatesOnDemand, extractGeoreferencingOnDemand, IfcParser, type GeoreferenceInfo, type IfcDataStore } from '../src/index.js';
import { file, LATER, METRES, project, type Georef } from './support/georef-projects.js';

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });

/** Metres per local unit of the georeference: its own project's, where the reader names one. */
const unitOf = (info: GeoreferenceInfo | null, store: IfcDataStore): number => info?.projectLengthUnitScale ?? store.lengthUnitScale ?? 1;

/** Map metres per local unit, and the map position of the local origin in metres (the ePSet offsets in project units). */
function placement(info: GeoreferenceInfo | null, store: IfcDataStore) {
  const unit = unitOf(info, store);
  const conversion = info!.mapConversion!;
  const mapUnit = info!.projectedCRS?.mapUnitScale ?? (info!.source === 'ePSetMapConversion' ? unit : 1);
  return {
    metresPerMetre: ((conversion.scale ?? 1) * mapUnit) / unit,
    eastings: conversion.eastings * mapUnit,
    height: conversion.orthogonalHeight * mapUnit,
  };
}

async function read(...projects: string[]) {
  const store = await parse(file(...projects));
  return { store, info: extractGeoreferencingOnDemand(store) };
}

describe('the georeference of a later project (#14634)', () => {
  it.each<[Georef]>([['conversion'], ['epset']])('%s: same place and size in either order of units, as the project alone', async (georef) => {
    const alone = await read(project(0, 'mm', georef));
    expect(alone.info?.projectLengthUnitScale).toBeUndefined();
    const expected = placement(alone.info, alone.store);
    expect(expected).toEqual({ metresPerMetre: 1, eastings: 2600000, height: 400 });
    for (const [first, later] of [['m', 'mm'], ['mm', 'm']] as const) {
      const { store, info } = await read(project(0, first), project(1, later, georef));
      expect(info?.projectLengthUnitScale).toBe(METRES[later]);
      expect(placement(info, store)).toEqual(expected);
    }
  });

  it('follows a SourceCRS sub-context to the project that lists its parent', async () => {
    const { info } = await read(project(0, 'm'), project(1, 'mm', 'conversion'));
    expect(info?.mapConversion?.sourceCRS).toBe(1_000_011);
    expect(info?.projectLengthUnitScale).toBe(0.001);
  });

  it('reads the site fallback of a later project in its unit', async () => {
    const { store, info } = await read(project(0, 'm'), project(1, 'mm', 'site'));
    expect(info?.source).toBe('siteLocation');
    expect(info!.mapConversion!.orthogonalHeight * unitOf(info, store)).toBe(400);
  });

  it('leaves a project in the unit of the file without the field, and so a file with one project', async () => {
    for (const projects of [[project(0, 'mm', 'conversion')], [project(0, 'mm'), project(1, 'mm', 'conversion')], [project(0, 'm'), project(1, 'none', 'conversion')]]) {
      const { info } = await read(...projects);
      expect(info?.mapConversion).toBeDefined();
      expect(info && 'projectLengthUnitScale' in info).toBe(false);
    }
  });

  it('passes over an object in no project that the property set is attached to first', async () => {
    const orphan = `#77=IFCBUILDINGELEMENTPROXY('0orphan000000000000000',$,'O',$,$,$,$,$,$);`;
    const set = project(1, 'mm', 'epset');
    const mixed = set.replace(`(#${LATER + 1}),#${LATER + 40});`, `(#77,#${LATER + 20}),#${LATER + 40});`);
    expect(mixed).not.toBe(set);
    expect((await read(project(0, 'm'), orphan, mixed)).info?.projectLengthUnitScale).toBe(0.001);
  });

  it('finds the relationship of a property set named with leading zeros', async () => {
    const set = project(1, 'mm', 'epset');
    const padded = set.replace(`(#${LATER + 1}),#${LATER + 40});`, `(#${LATER + 1}),#000${LATER + 40});`);
    expect(padded).not.toBe(set);
    expect((await read(project(0, 'm'), padded)).info?.projectLengthUnitScale).toBe(0.001);
  });

  it('finds a property set named in an IfcPropertySetDefinitionSet, alone or beside another', async () => {
    const set = project(1, 'mm', 'epset');
    for (const definitions of [`IFCPROPERTYSETDEFINITIONSET((#${LATER + 40}))`, `IFCPROPERTYSETDEFINITIONSET((#${LATER + 45},#${LATER + 40}))`, `(#${LATER + 45},#${LATER + 40})`]) {
      const text = set.replace(`(#${LATER + 1}),#${LATER + 40});`, `(#${LATER + 1}),${definitions});`);
      expect(text).not.toBe(set);
      const { store, info } = await read(project(0, 'm'), text);
      expect(placement(info, store), definitions).toEqual({ metresPerMetre: 1, eastings: 2600000, height: 400 });
    }
  });

  it('finds the relationship of property set #0', async () => {
    for (const reference of ['#0', '#00']) {
      const set = project(1, 'mm', 'epset').replace(`#${LATER + 40}=`, '#0=').replace(`),#${LATER + 40});`, `),${reference});`);
      const { info } = await read(project(0, 'm'), set);
      expect(info?.mapConversion?.id).toBe(0);
      expect(info?.projectLengthUnitScale, reference).toBe(0.001);
    }
  });

  it('completes the plain property set from a scaled one only in the same length unit', async () => {
    // The plain set of the first project, in metres, states no height; the scaled set of the second one does, in its unit.
    const plain = [
      `#40=IFCPROPERTYSET('0mapconversion00000000',$,'ePSet_MapConversion',$,(#41,#42));`,
      `#41=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);`, `#42=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200000.),$);`,
      `#47=IFCRELDEFINESBYPROPERTIES('0defines0000000000000',$,$,$,(#1),#40);`,
    ].join('\n');
    for (const [unit, height] of [['mm', 0], ['m', 400]] as const) {
      const scaled = project(1, unit, 'epset').replace("'ePSet_MapConversion'", "'ePSet_MapConversionScaled'");
      const { info } = await read(project(0, 'm'), plain, scaled);
      expect(info?.mapConversion, unit).toMatchObject({ eastings: 2600000, northings: 1200000, orthogonalHeight: height });
      expect(info && 'projectLengthUnitScale' in info, unit).toBe(false);
    }
  });

  it('does not complete it when the unit one of them inherits from the first project cannot be read', async () => {
    // The plain set belongs to the second project, which declares no unit; the placeholder of the first one's is a metre.
    const plain = [
      `#${LATER + 40}=IFCPROPERTYSET('1mapconversion00000000',$,'ePSet_MapConversion',$,(#${LATER + 41},#${LATER + 42}));`,
      `#${LATER + 41}=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);`, `#${LATER + 42}=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200000.),$);`,
      `#${LATER + 47}=IFCRELDEFINESBYPROPERTIES('1defines0000000000000',$,$,$,(#${LATER + 1}),#${LATER + 40});`,
    ].join('\n');
    const scaled = project(2, 'm', 'epset').replace("'ePSet_MapConversion'", "'ePSet_MapConversionScaled'");
    for (const [first, height] of [['unreadable', 0], ['mm', 0], ['m', 400]] as const) {
      const { info } = await read(project(0, first), project(1, 'none'), plain, scaled);
      expect(info?.mapConversion, first).toMatchObject({ eastings: 2600000, northings: 1200000, orthogonalHeight: height });
    }
  });

  it("does not take the first project's unreadable unit for the later project's", async () => {
    const undeclared = (await read(project(0, 'unreadable'), project(1, 'none', 'conversion'))).info;
    expect(undeclared?.mapConversion?.eastings).toBe(2600000);
    expect(undeclared && 'projectLengthUnitScale' in undeclared).toBe(false);
    // Metres: equal to the placeholder of the unit that cannot be read, and named all the same.
    for (const unit of ['m', 'mm'] as const) {
      expect((await read(project(0, 'unreadable'), project(1, unit, 'conversion'))).info?.projectLengthUnitScale).toBe(METRES[unit]);
    }
  });

  it('guesses nothing when the length unit of the owning project cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const georef of ['conversion', 'epset'] as const) {
        // A site of the first project would be the fallback: it is not taken.
        const { info } = await read(project(0, 'm', 'site'), project(1, 'unreadable', georef));
        expect(info?.mapConversion).toBeUndefined();
        expect(info?.transformMatrix).toBeUndefined();
        expect(info?.source).toBeUndefined();
        expect(info?.projectedCRS?.name).toBe('EPSG:2056');
        expect(info?.hasGeoreference).toBe(true);
        expect(info?.projectLengthUnitScale).toBeNull();
      }
      const { info } = await read(project(0, 'm'), project(1, 'unreadable', 'site'));
      expect(info?.source).toBe('siteLocation');
      expect(info?.mapConversion).toMatchObject({ eastings: 8.25, northings: 47.5, orthogonalHeight: 0, unstated: ['orthogonalHeight'] });
      expect(info?.projectLengthUnitScale).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the plane-angle unit of a later rigid operation (#14634)', () => {
  const lonLat = (info: GeoreferenceInfo | null) => [info?.mapConversion?.eastings, info?.mapConversion?.northings].map((v) => v?.toFixed(9));
  const PLACE = ['8.594366927', '45.836623610'];

  it('is the unit the owning project declares', async () => {
    expect(lonLat((await read(project(0, 'm', 'none', 'degree'), project(1, 'm', 'rigid', 'radian'))).info)).toEqual(PLACE);
    expect(lonLat((await read(project(0, 'm', 'none', 'radian'), project(1, 'm', 'rigid', 'degree'))).info)).toEqual(PLACE);
  });

  it('is read through a chain of conversion-based units', async () => {
    const id = (n: number) => `#${n + LATER}`;
    // A degree of one degree of 0.01745... rad.
    const chained = project(1, 'm', 'rigid', 'degree').replace(`IFCPLANEANGLEMEASURE(0.0174532925199433),${id(7)})`, `IFCPLANEANGLEMEASURE(1.),${id(70)})`)
      .concat(`\n${id(70)}=IFCCONVERSIONBASEDUNIT(${id(9)},.PLANEANGLEUNIT.,'DEGREE',${id(71)});`, `\n${id(71)}=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),${id(7)});`);
    expect(chained).toContain(`IFCPLANEANGLEMEASURE(1.),${id(70)})`);
    expect(lonLat((await read(project(0, 'm', 'none', 'radian'), chained)).info)).toEqual(PLACE);
  });

  it("is the first project's when a later project declares none, as for the later project's objects", async () => {
    // The later project's coordinates are in degrees, the first project's unit.
    const { info } = await read(project(0, 'm', 'none', 'degree'), project(1, 'm', 'rigid', 'none'));
    expect(lonLat(info)).toEqual(PLACE);
  });

  it('places nothing, keeps the CRS and takes no fallback when the owning project declares one that cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { info } = await read(project(0, 'm', 'site', 'degree'), project(1, 'm', 'rigid', 'unreadable'));
      expect(info?.mapConversion).toBeUndefined();
      expect(info?.source).toBeUndefined();
      expect(info?.projectedCRS?.name).toBe('EPSG:4326');
      expect(info?.projectLengthUnitScale).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  /** The rigid operation as IFC2X3-style property sets on the later project's site, and what its CRS set says of its AngleUnit. */
  const sets = (angleUnit: string) => {
    const id = (n: number) => `#${n + LATER}`;
    return [
      `${id(60)}=IFCPROPERTYSET('1rigidset0000000000000',$,'ePSet_RigidOperation',$,(${id(61)},${id(62)}));`,
      `${id(61)}=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCPLANEANGLEMEASURE(0.15),$);`,
      `${id(62)}=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCPLANEANGLEMEASURE(0.8),$);`,
      `${id(63)}=IFCPROPERTYSET('1geographicset000000000',$,'ePSet_GeographicCRS',$,(${id(64)}${angleUnit && `,${id(65)}`}));`,
      `${id(64)}=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);`,
      ...(angleUnit ? [`${id(65)}=IFCPROPERTYSINGLEVALUE('AngleUnit',$,${angleUnit},$);`] : []),
      `${id(66)}=IFCRELDEFINESBYPROPERTIES('1rigidrel0000000000000',$,$,$,(${id(20)}),${id(60)});`,
    ].join('\n');
  };

  it('is the unit of the owning project for the property sets too, unless their AngleUnit has a value', async () => {
    for (const angleUnit of ['', '$', "IFCLABEL('')"]) {
      const { info } = await read(project(0, 'm', 'none', 'degree'), project(1, 'm', 'none', 'radian'), sets(angleUnit));
      expect(lonLat(info), angleUnit).toEqual(PLACE);
    }
    // Stated: the unit of neither project.
    const stated = await read(project(0, 'm', 'none', 'degree'), project(1, 'm', 'none', 'degree'), sets("IFCLABEL('RADIAN')"));
    expect(lonLat(stated.info)).toEqual(PLACE);
  });

  it('does not refuse a file whose rigid operation sets stand beside a map conversion set, which wins', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // The map conversion set places nothing, so the site does, as if the rigid operation sets were not there.
      const empty = `#90=IFCPROPERTYSET('0emptyset0000000000000',$,'ePSet_MapConversion',$,());`;
      const { info } = await read(project(0, 'm', 'site', 'degree'), project(1, 'm', 'none', 'unreadable'), sets(''), empty);
      const without = await read(project(0, 'm', 'site', 'degree'), project(1, 'm', 'none', 'unreadable'), empty);
      expect(info?.projectLengthUnitScale).toBeUndefined();
      expect(info?.source).toBe(without.info?.source);
      expect(info?.mapConversion).toEqual(without.info?.mapConversion);
    } finally {
      warn.mockRestore();
    }
  });

  it('does not refuse property sets with length coordinates: no angle unit is missing, and the site places the file', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const lengths = sets('').replace('IFCPLANEANGLEMEASURE(0.15)', 'IFCLENGTHMEASURE(2600000.)').replace('IFCPLANEANGLEMEASURE(0.8)', 'IFCLENGTHMEASURE(1200000.)')
        .replace("IFCLABEL('EPSG:4326')", '$');
      for (const angle of ['radian', 'unreadable'] as const) {
        const { info } = await read(project(0, 'm', 'site', 'degree'), project(1, 'm', 'none', angle), lengths);
        expect(info, angle).toMatchObject({ source: 'siteLocation', mapConversion: { eastings: 8.25, northings: 47.5 } });
        expect(info?.projectLengthUnitScale, angle).toBeUndefined();
      }
      // Plane angles are refused, and so are those whose later copy without a value hides nothing.
      const copy = sets('').replace(`,#${LATER + 62}));`, `,#${LATER + 62},#${LATER + 67}));`).concat(`\n#${LATER + 67}=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,$,$);`);
      for (const angles of [sets(''), copy]) {
        const { info } = await read(project(0, 'm', 'site', 'degree'), project(1, 'm', 'none', 'unreadable'), angles);
        expect([info?.mapConversion, info?.projectLengthUnitScale]).toEqual([undefined, null]);
      }
    } finally {
      warn.mockRestore();
    }
  });

  /** `text` of the later project with its second unit, the plane angle, named by a reference to no record. */
  const dangling = (text: string) => {
    const out = text.replace(`(#${LATER + 3},#${LATER + 4})`, `(#${LATER + 3},#${LATER + 999})`);
    expect(out).not.toBe(text);
    return out;
  };

  it('places nothing when a unit reference of the owning project names no record: it may be the plane-angle unit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const first = project(0, 'm', 'site', 'degree');
      const refused = [
        await read(first, dangling(project(1, 'm', 'rigid', 'radian'))),
        await read(first, dangling(project(1, 'm', 'none', 'radian')), sets('')),
      ];
      for (const { info, store } of refused) {
        expect(info?.mapConversion).toBeUndefined();
        expect(info?.source).toBeUndefined();
        expect(info?.projectedCRS?.name).toBe('EPSG:4326');
        expect(info?.projectLengthUnitScale).toBeNull();
        // The diagnosis does not show the guess either.
        const candidates = extractGeoreferenceCandidatesOnDemand(store)!;
        expect([candidates.winner, candidates.entities.mapConversion, candidates.ePSetMapConversion?.mapConversion]).toEqual([undefined, undefined, undefined]);
      }
      // A unit stated for the coordinates themselves, and a map conversion beside the operation, need no project unit.
      expect(lonLat((await read(first, dangling(project(1, 'm', 'none', 'degree')), sets("IFCLABEL('RADIAN')"))).info)).toEqual(PLACE);
      const both = dangling(project(1, 'm', 'rigid', 'radian')).concat('\n', `#${LATER + 32}=IFCMAPCONVERSION(#${LATER + 11},#${LATER + 50},2600000.,1200000.,400.,$,$,1.);`);
      expect((await read(first, both)).info).toMatchObject({ source: 'mapConversion', mapConversion: { eastings: 2600000 } });
    } finally {
      warn.mockRestore();
    }
  });

  it('is its own for the entities and for the property sets of a diagnosis', async () => {
    // The entities of the first project in degrees, the property sets of the second one in radians: the same place.
    const store = await parse(file(project(0, 'm', 'rigid', 'degree'), project(1, 'm', 'none', 'radian'), sets('')));
    const candidates = extractGeoreferenceCandidatesOnDemand(store)!;
    expect(lonLat(candidates.entities)).toEqual(PLACE);
    expect(lonLat(candidates.ePSetMapConversion)).toEqual(PLACE);
    expect(candidates.winner).toBe('rigidOperation');
  });
});
