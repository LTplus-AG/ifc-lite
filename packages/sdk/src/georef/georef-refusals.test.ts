/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `bim.georef` refusals: every write that would need a guess, has nothing
 * to anchor to, or would leave contradicting values is refused, names the
 * input it needs, and leaves the session untouched.
 */

import { describe, expect, it } from 'vitest';
import { parseModel } from '@ifc-lite/parser';
import { HeadlessBackend, openModel, type HeadlessModelSession } from '../headless.js';
import { BimContext } from '../context.js';
import { GeoreferencingError, type GeoreferencingSetInput } from './types.js';
import { readSourceGeoreferencing } from './read.js';

function step(schema: string, data: string): Uint8Array {
  return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${data}
ENDSEC;
END-ISO-10303-21;
`);
}

const UNITS = `#90=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#91=IFCUNITASSIGNMENT((#90));`;
const WITH_CONTEXT = `#1=IFCPROJECT('0YvCT2_$X3_xJG3rzD8L_8',$,'P',$,$,$,$,(#5),#91);
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCAXIS2PLACEMENT3D(#2,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);
#6=IFCSITE('1Pbuu0tu59NfhrTsztVBK1',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
${UNITS}`;
const NO_CONTEXT = `#1=IFCPROJECT('0YvCT2_$X3_xJG3rzD8L_8',$,'P',$,$,$,$,$,#91);
${UNITS}`;

const VALID: GeoreferencingSetInput = {
  ProjectedCRS: { Name: 'EPSG:2056', MapUnit: 'METRE' },
  MapConversion: { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 400 },
};

async function open(schema: string, data: string): Promise<HeadlessModelSession> {
  return openModel(step(schema, data), { disableWorkerScan: true });
}

function refusal(fn: () => unknown): GeoreferencingError {
  try {
    fn();
  } catch (err) {
    if (err instanceof GeoreferencingError) return err;
    throw err;
  }
  throw new Error('expected a GeoreferencingError');
}

/** Run `fn`, expect a refusal, and check the session holds nothing afterwards. */
function refusedCleanly(model: HeadlessModelSession, fn: () => unknown): GeoreferencingError {
  // FILE_NAME carries the export time, which may tick between the two exports.
  const exported = () => String(model.bim.export.ifc()).replace(/FILE_NAME\([^;]*\);/, 'FILE_NAME();');
  const before = exported();
  const err = refusal(fn);
  expect(model.bim.georef.get().pending).toBe(false);
  expect(exported()).toBe(before);
  return err;
}

describe('bim.georef refusals', () => {
  it('refuses without an IfcGeometricRepresentationContext to anchor to', async () => {
    const model = await open('IFC4', NO_CONTEXT);
    try {
      const err = refusedCleanly(model, () => model.bim.georef.set(VALID));
      expect(err.code).toBe('NO_ANCHOR');
      expect(err.missing).toEqual(['IfcGeometricRepresentationContext']);
    } finally { model.close(); }
  });

  it('names every missing mandatory input at once', async () => {
    const model = await open('IFC4', WITH_CONTEXT);
    try {
      const err = refusedCleanly(model, () => model.bim.georef.set({
        ProjectedCRS: {} as GeoreferencingSetInput['ProjectedCRS'],
        MapConversion: { Eastings: 1 } as GeoreferencingSetInput['MapConversion'],
      }));
      expect(err.code).toBe('MISSING_INPUT');
      expect(err.missing).toEqual(['ProjectedCRS.Name', 'MapConversion.Northings', 'MapConversion.OrthogonalHeight']);
    } finally { model.close(); }
  });

  it('never assumes a map unit', async () => {
    const model = await open('IFC4', WITH_CONTEXT);
    try {
      const err = refusedCleanly(model, () => model.bim.georef.set({ ...VALID, ProjectedCRS: { Name: 'EPSG:2056' } }));
      expect(err.code).toBe('MISSING_INPUT');
      expect(err.missing).toEqual(['ProjectedCRS.MapUnit']);
      expect(err.message).toContain('does not guess');
    } finally { model.close(); }
  });

  it('refuses a map unit the writer cannot express instead of writing metres', async () => {
    const model = await open('IFC4', WITH_CONTEXT);
    try {
      const err = refusedCleanly(model, () => model.bim.georef.set({ ...VALID, ProjectedCRS: { Name: 'EPSG:2056', MapUnit: 'DEGREE' } }));
      expect(err.code).toBe('INVALID_INPUT');
      expect(err.missing).toEqual(['ProjectedCRS.MapUnit']);
    } finally { model.close(); }
  });

  it.each([
    ['an angle that disagrees with the vector', { MapConversion: { ...VALID.MapConversion, XAxisAbscissa: 1, XAxisOrdinate: 0 }, rotationDegrees: 10 }, 'CONTRADICTION'],
    ['half a vector', { MapConversion: { ...VALID.MapConversion, XAxisAbscissa: 1 } }, 'MISSING_INPUT'],
    ['the zero vector', { MapConversion: { ...VALID.MapConversion, XAxisAbscissa: 0, XAxisOrdinate: 0 } }, 'INVALID_INPUT'],
    ['a zero scale', { MapConversion: { ...VALID.MapConversion, Scale: 0 } }, 'INVALID_INPUT'],
    ['a non-finite easting', { MapConversion: { ...VALID.MapConversion, Eastings: Number.NaN } }, 'INVALID_INPUT'],
  ] as const)('refuses %s', async (_name, patch, code) => {
    const model = await open('IFC4', WITH_CONTEXT);
    try {
      expect(refusedCleanly(model, () => model.bim.georef.set({ ...VALID, ...patch } as GeoreferencingSetInput)).code).toBe(code);
    } finally { model.close(); }
  });

  it('accepts an angle and a vector that agree, and writes the vector as given', async () => {
    const model = await open('IFC4', WITH_CONTEXT);
    try {
      const result = model.bim.georef.set({
        ...VALID,
        MapConversion: { ...VALID.MapConversion, XAxisAbscissa: 0.8660254, XAxisOrdinate: 0.5 },
        rotationDegrees: 30,
      });
      expect(result.state.MapConversion).toMatchObject({ XAxisAbscissa: 0.8660254, XAxisOrdinate: 0.5 });
    } finally { model.close(); }
  });

  it('requires replace for a georeferencing set earlier in the same session', async () => {
    const model = await open('IFC4', WITH_CONTEXT);
    try {
      model.bim.georef.set(VALID);
      const err = refusal(() => model.bim.georef.set(VALID));
      expect(err.code).toBe('ALREADY_GEOREFERENCED');
      model.bim.georef.set({ ...VALID, MapConversion: { ...VALID.MapConversion, Eastings: 2600001 }, replace: true });
      expect(model.bim.georef.get().MapConversion?.Eastings).toBe(2600001);
      // An update of a session-created georeferencing rewrites the creation.
      model.bim.georef.update({ MapConversion: { OrthogonalHeight: 401 } });
      const text = String(model.bim.export.ifc());
      expect(text.match(/=IFCMAPCONVERSION\(/g)?.length).toBe(1);
      expect(text).toMatch(/IFCMAPCONVERSION\(#5,#\d+,2600001\.,1200000\.,401\.,\$,\$,\$\);/);
    } finally { model.close(); }
  });

  it('refuses update and remove on a model that is not georeferenced', async () => {
    const model = await open('IFC4', WITH_CONTEXT);
    try {
      expect(refusedCleanly(model, () => model.bim.georef.update({ MapConversion: { Eastings: 1 } })).code).toBe('NOT_GEOREFERENCED');
      expect(refusedCleanly(model, () => model.bim.georef.remove()).code).toBe('NOT_GEOREFERENCED');
    } finally { model.close(); }
  });

  // #12262: the reader also places IFC2X3 models by the IFC4X3 operation sets
  // (ePset_RigidOperation & co). An update knew only ePSet_MapConversion, so it
  // wrote a partial one beside the rigid set, which then won: Northings 0.
  const RIGID_EPSETS = `${WITH_CONTEXT}
#10=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCLENGTHMEASURE(2600000.),$);
#11=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCLENGTHMEASURE(1200000.),$);
#12=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(400.),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_RigidOperation',$,(#10,#11,#12));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_ProjectedCRS',$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#21);`;

  it('reads an IFC2X3 ePset_RigidOperation as a rigid operation, refuses update, and remove takes it away', async () => {
    const model = await open('IFC2X3', RIGID_EPSETS);
    try {
      const state = model.bim.georef.get();
      expect(state.MapConversion).toBeNull();
      expect(state.RigidOperation).toMatchObject({ FirstCoordinate: 2600000, SecondCoordinate: 1200000, Height: 400 });
      expect(state.ProjectedCRS?.type).toBe('ePSet_ProjectedCRS');
      expect(refusedCleanly(model, () => model.bim.georef.update({ ProjectedCRS: { MapUnit: 'METRE' }, MapConversion: { Eastings: 2600100 } })).code).toBe('UNSUPPORTED_RECORD');
      model.bim.georef.remove();
      expect(String(model.bim.export.ifc())).not.toMatch(/ePset_RigidOperation/i);
    } finally { model.close(); }
  });

  it('keeps reporting an ePset_RigidOperation placement, as untrusted, after a property edit in it', async () => {
    const model = await open('IFC2X3', RIGID_EPSETS);
    try {
      model.bim.mutate.setProperty({ modelId: 'model', expressId: 6 }, 'ePset_RigidOperation', 'Height', 401);
      const state = model.bim.georef.get();
      expect(state.hasGeoreference).toBe(true);
      expect(state.untrusted?.join(' ')).toMatch(/ePset_RigidOperation/);
    } finally { model.close(); }
  });

  it('says an IFC4 ePset_RigidOperation reading is untrusted after a property edit in it', async () => {
    const model = await open('IFC4', RIGID_EPSETS);
    try {
      expect(model.bim.georef.get().RigidOperation).not.toBeNull();
      model.bim.mutate.setProperty({ modelId: 'model', expressId: 6 }, 'ePset_RigidOperation', 'Height', 401);
      expect(model.bim.georef.get().untrusted?.length).toBeGreaterThan(0);
    } finally { model.close(); }
  });

  // #12262: an ePSet_MapConversion pair beside an ePset_MapConversionScaled that supplies the factors.
  const SCALED_EPSETS = `${WITH_CONTEXT}
#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);
#11=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200000.),$);
#12=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(400.),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePSet_MapConversion',$,(#10,#11,#12));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#23=IFCPROPERTYSINGLEVALUE('MapUnit',$,IFCLABEL('METRE'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePSet_ProjectedCRS',$,(#20,#23));
#22=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#21);
#30=IFCPROPERTYSINGLEVALUE('FactorX',$,IFCREAL(0.9996),$);
#31=IFCPROPERTYSET('1If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_MapConversionScaled',$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('1AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#31);`;

  it('refuses an IFC2X3 update beside an ePset_MapConversionScaled, naming it', async () => {
    const model = await open('IFC2X3', SCALED_EPSETS);
    try {
      const err = refusedCleanly(model, () => model.bim.georef.update({ MapConversion: { Eastings: 2600100 } }));
      expect(err.code).toBe('UNSUPPORTED_RECORD');
      expect(err.message).toMatch(/ePset_MapConversionScaled/);
    } finally { model.close(); }
  });

  it('beside an ePset_MapConversionScaled, an edit leaves get() untrusted with no unit to carry (#12262)', async () => {
    const model = await open('IFC2X3', SCALED_EPSETS);
    try {
      model.bim.mutate.setProperty({ modelId: 'model', expressId: 6 }, 'ePSet_MapConversion', 'Eastings', 2600100);
      const state = model.bim.georef.get();
      expect(state.untrusted?.join(' ')).toMatch(/ePset_MapConversionScaled/);
      expect(state.ProjectedCRS?.mapUnitResolved).toBe(false);
    } finally { model.close(); }
  });

  it('updates an IFC4 model whose IfcProjectedCRS governs, beside an operation set the reader never reaches', async () => {
    const model = await open('IFC4', `${WITH_CONTEXT}
#40=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#90);
#30=IFCPROPERTYSINGLEVALUE('FactorX',$,IFCREAL(0.9996),$);
#31=IFCPROPERTYSET('1If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_MapConversionScaled',$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('1AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#31);`);
    try {
      model.bim.georef.update({ MapConversion: VALID.MapConversion });
      expect(String(model.bim.export.ifc())).toMatch(/IFCMAPCONVERSION\(#5,#40,2600000\.,1200000\.,400\./);
    } finally { model.close(); }
  });

  it('a deleted ePSet_MapConversion beside an ePset_MapConversionScaled leaves get() untrusted (#12262)', async () => {
    const { store } = await parseModel(step('IFC2X3', SCALED_EPSETS), { disableWorkerScan: true });
    const backend = new HeadlessBackend(store, 'm.ifc', 'model');
    const bim = new BimContext({ backend });
    backend.ensureEditor().getMutationView().deletePropertySet(6, 'ePSet_MapConversion');
    expect(bim.georef.get().untrusted?.join(' ')).toMatch(/ePset_MapConversionScaled/);
  });

  it('types an ePset_GeographicCRS reading as a convention set, not an IfcGeographicCRS', async () => {
    const model = await open('IFC2X3', `${WITH_CONTEXT}
#10=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCPLANEANGLEMEASURE(8.5),$);
#11=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCPLANEANGLEMEASURE(47.25),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_RigidOperation',$,(#10,#11));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);
#23=IFCPROPERTYSINGLEVALUE('AngleUnit',$,IFCLABEL('DEGREE'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_GeographicCRS',$,(#20,#23));
#22=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#21);`);
    try {
      // Its DEGREE is an angle unit: never carried into a write as a map unit.
      expect(model.bim.georef.get().ProjectedCRS).toMatchObject({ type: 'ePSet_ProjectedCRS', Name: 'EPSG:4326', mapUnitResolved: false });
    } finally { model.close(); }
  });

  // #12262: a model placed by an ePset_MapConversionScaled alone.
  const SCALED_ONLY = `${WITH_CONTEXT}
#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);
#11=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200000.),$);
#12=IFCPROPERTYSINGLEVALUE('FactorX',$,IFCREAL(0.9996),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_MapConversionScaled',$,(#10,#11,#12));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);`;

  it('keeps reporting an ePset_MapConversionScaled placement after a property edit in it (#12262)', async () => {
    const model = await open('IFC2X3', `${SCALED_ONLY}
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_ProjectedCRS',$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#21);`);
    try {
      model.bim.mutate.setProperty({ modelId: 'model', expressId: 6 }, 'ePset_MapConversionScaled', 'FactorX', 0.9995);
      const state = model.bim.georef.get();
      expect(state.hasGeoreference).toBe(true);
      expect(state.MapConversion?.Eastings).toBe(2600000);
      expect(state.untrusted?.join(' ')).toMatch(/ePset_MapConversionScaled/);
    } finally { model.close(); }
  });

  it('an unnamed IfcProjectedCRS does not hide an edit that completes an ePset_RigidOperation (#12262)', async () => {
    // The reader refuses the rigid set (no SecondCoordinate) and stops at nothing: the CRS has no name.
    const model = await open('IFC4', `${WITH_CONTEXT}
#40=IFCPROJECTEDCRS('',$,$,$,$,$,#90);
#10=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCLENGTHMEASURE(2600000.),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_RigidOperation',$,(#10));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);`);
    try {
      model.bim.mutate.setProperty({ modelId: 'model', expressId: 6 }, 'ePset_RigidOperation', 'SecondCoordinate', 1200000);
      expect(model.bim.georef.get().untrusted?.length).toBeGreaterThan(0);
    } finally { model.close(); }
  });

  it('after an edit, get() reads an ePSet_ProjectedCRS Name the way the reader does when a later copy is empty (#12262)', async () => {
    const model = await open('IFC2X3', `${WITH_CONTEXT}
#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePSet_MapConversion',$,(#10));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#23=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL(''),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePSet_ProjectedCRS',$,(#20,#23));
#22=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#21);`);
    try {
      expect(model.bim.georef.get().ProjectedCRS?.Name).toBe('EPSG:2056');
      model.bim.mutate.setProperty({ modelId: 'model', expressId: 6 }, 'ePSet_MapConversion', 'Eastings', 2600100);
      expect(model.bim.georef.get().ProjectedCRS?.Name).toBe('EPSG:2056');
    } finally { model.close(); }
  });

  it('types an ePSet reading carried precomputed (no record behind its ids) as a convention set (#12262)', async () => {
    const { store } = await parseModel(step('IFC2X3', WITH_CONTEXT), { disableWorkerScan: true });
    store.georeferencing = {
      hasGeoreference: true,
      source: 'ePSetMapConversion',
      mapConversion: { id: 0, sourceCRS: 0, targetCRS: 0, eastings: 2600000, northings: 1200000, orthogonalHeight: 400 },
      projectedCRS: { id: 0, name: 'EPSG:2056' },
    };
    expect(readSourceGeoreferencing(store, 'model').ProjectedCRS?.type).toBe('ePSet_ProjectedCRS');
  });

  it('updates an IFC2X3 pair beside an ePset_GeographicCRS the reader ignores (#12262)', async () => {
    const model = await open('IFC2X3', `${WITH_CONTEXT}
#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);
#11=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200000.),$);
#12=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(400.),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePSet_MapConversion',$,(#10,#11,#12));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#23=IFCPROPERTYSINGLEVALUE('MapUnit',$,IFCLABEL('METRE'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePSet_ProjectedCRS',$,(#20,#23));
#22=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#21);
#30=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);
#31=IFCPROPERTYSET('1If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_GeographicCRS',$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('1AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#31);`);
    try {
      model.bim.georef.update({ MapConversion: { Eastings: 2600010 } });
      expect(model.bim.georef.get().MapConversion?.Eastings).toBe(2600010);
      expect(model.bim.georef.get().untrusted).toBeUndefined();
    } finally { model.close(); }
  });

  it('flags two ePset_RigidOperation copies out of id order, with a view as without (#12262)', async () => {
    const model = await open('IFC2X3', `${WITH_CONTEXT}
#63=IFCPROPERTYSET('3If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_RigidOperation',$,(#61,#62));
#61=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCLENGTHMEASURE(2700000.),$);
#62=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCLENGTHMEASURE(1300000.),$);
#64=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R9',$,$,$,(#6),#63);
#10=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCLENGTHMEASURE(2600000.),$);
#11=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCLENGTHMEASURE(1200000.),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_RigidOperation',$,(#10,#11));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_ProjectedCRS',$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#21);`);
    try {
      expect(model.bim.georef.get().untrusted?.join(' ')).toMatch(/epset_rigidoperation|ePset_RigidOperation/);
      model.bim.mutate.setProperty({ modelId: 'model', expressId: 6 }, 'Pset_Other', 'X', 'y');
      expect(model.bim.georef.get().untrusted?.join(' ')).toMatch(/epset_rigidoperation|ePset_RigidOperation/);
    } finally { model.close(); }
  });

  it('an edit to an ePset_GeographicCRS the reader ignores leaves an IFC4 convention reading trusted (#12262)', async () => {
    const model = await open('IFC4', `${WITH_CONTEXT}
#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);
#11=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(1200000.),$);
#12=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(400.),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePSet_MapConversion',$,(#10,#11,#12));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#23=IFCPROPERTYSINGLEVALUE('MapUnit',$,IFCLABEL('METRE'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePSet_ProjectedCRS',$,(#20,#23));
#22=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#21);
#30=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);
#31=IFCPROPERTYSET('1If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_GeographicCRS',$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('1AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#31);`);
    try {
      model.bim.mutate.setProperty({ modelId: 'model', expressId: 6 }, 'ePset_GeographicCRS', 'Name', 'EPSG:4258');
      expect(model.bim.georef.get().untrusted).toBeUndefined();
    } finally { model.close(); }
  });

  /** An IFC4 convention pair beside an ePset_GeographicCRS the reader ignores (#31, its property #30, its relationship #32). */
  const IGNORED_GEOGRAPHIC_CRS = `${WITH_CONTEXT}
#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePSet_MapConversion',$,(#10));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#23=IFCPROPERTYSINGLEVALUE('MapUnit',$,IFCLABEL('METRE'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePSet_ProjectedCRS',$,(#20,#23));
#22=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#21);
#30=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);
#31=IFCPROPERTYSET('1If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_GeographicCRS',$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('1AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#31);`;

  it('a generic edit to a property record of an ePset_GeographicCRS the reader ignores leaves the reading trusted (#12295)', async () => {
    const model = await open('IFC4', IGNORED_GEOGRAPHIC_CRS);
    try {
      model.bim.mutate.setAttribute({ modelId: 'model', expressId: 30 }, 'Description', 'ignored');
      expect(model.bim.georef.get().untrusted).toBeUndefined();
      expect(model.bim.georef.get().ProjectedCRS?.mapUnitResolved).toBe(true);
      // The same edit to a record of a set the reader uses is still flagged.
      model.bim.mutate.setAttribute({ modelId: 'model', expressId: 20 }, 'Description', 'used');
      expect(model.bim.georef.get().untrusted?.length).toBeGreaterThan(0);
    } finally { model.close(); }
  });

  it('re-pointing the relationship of an ignored ePset_GeographicCRS is still flagged (#12295)', async () => {
    const model = await open('IFC4', IGNORED_GEOGRAPHIC_CRS);
    try {
      // Now a second attachment of the map conversion.
      model.bim.mutate.setAttribute({ modelId: 'model', expressId: 32 }, 'RelatingPropertyDefinition', '#13');
      expect(model.bim.georef.get().untrusted?.length).toBeGreaterThan(0);
    } finally { model.close(); }
  });

  it('an edit to a property record an ignored and a used set both list is flagged (#12295)', async () => {
    // #20 sits in the ePSet_ProjectedCRS and in the ePset_GeographicCRS.
    const model = await open('IFC4', IGNORED_GEOGRAPHIC_CRS.replace("'ePset_GeographicCRS',$,(#30)", "'ePset_GeographicCRS',$,(#30,#20)"));
    try {
      model.bim.mutate.setAttribute({ modelId: 'model', expressId: 20 }, 'Description', 'shared');
      expect(model.bim.georef.get().untrusted?.length).toBeGreaterThan(0);
    } finally { model.close(); }
  });

  it('once a created convention set lists a record of an ignored set, an edit to that record is flagged (#12295)', async () => {
    const { store } = await parseModel(step('IFC4', IGNORED_GEOGRAPHIC_CRS), { disableWorkerScan: true });
    const backend = new HeadlessBackend(store, 'm.ifc', 'model');
    const bim = new BimContext({ backend });
    backend.ensureEditor().getMutationView().createEntity('IfcPropertySet', ['1VQ9wAx1j4Bh3OB5NYQuhQ', null, 'ePSet_MapConversion', null, [30]]);
    bim.mutate.setAttribute({ modelId: 'model', expressId: 30 }, 'Description', 'now read');
    expect(bim.georef.get().untrusted?.join(' ')).toMatch(/#30\b/);
  });

  it('retyping a property record of an ignored set is still flagged (#12295)', async () => {
    const { store } = await parseModel(step('IFC4', IGNORED_GEOGRAPHIC_CRS), { disableWorkerScan: true });
    const backend = new HeadlessBackend(store, 'm.ifc', 'model');
    const bim = new BimContext({ backend });
    backend.ensureEditor().getMutationView().setEntityType(30, 'IfcPropertySet');
    expect(bim.georef.get().untrusted?.join(' ')).toMatch(/#30\b/);
  });

  it('get() stays pending after a write when a generic edit adds an IFC4X3 operation set (#12295)', async () => {
    const model = await open('IFC2X3', WITH_CONTEXT);
    try {
      model.bim.georef.set(VALID);
      model.bim.mutate.setProperty({ modelId: 'model', expressId: 6 }, 'ePSet_MapConversionScaled', 'FactorX', 2);
      expect(model.bim.georef.get().untrusted?.length).toBeGreaterThan(0);
      expect(model.bim.georef.get().pending).toBe(true);
    } finally { model.close(); }
  });

  it('after the ePset_RigidOperation the reader used is deleted, get() no longer reports its placement (#12262)', async () => {
    const { store } = await parseModel(step('IFC2X3', RIGID_EPSETS), { disableWorkerScan: true });
    const backend = new HeadlessBackend(store, 'm.ifc', 'model');
    const bim = new BimContext({ backend });
    expect(bim.georef.get().RigidOperation).not.toBeNull();
    backend.ensureEditor().getMutationView().deletePropertySet(6, 'ePset_RigidOperation');
    // Only the ePset_ProjectedCRS is left, which places nothing: the export reads no georeference either.
    expect(bim.georef.get().RigidOperation).toBeNull();
  });

  it('a lone ePset_GeographicCRS, which the reader ignores, does not make the model georeferenced (#12262)', async () => {
    const model = await open('IFC2X3', `${WITH_CONTEXT}
#30=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:4326'),$);
#31=IFCPROPERTYSET('1If4Y3Lpv6dgTDkC5x_dnr',$,'ePset_GeographicCRS',$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('1AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#31);`);
    try {
      expect(refusedCleanly(model, () => model.bim.georef.remove()).code).toBe('NOT_GEOREFERENCED');
      expect(model.bim.georef.set(VALID).removed).toEqual([]);
      expect(model.bim.georef.get().MapConversion?.Eastings).toBe(2600000);
      // Not georeferencing, not replaced: the set stays in the file.
      expect(String(model.bim.export.ifc())).toMatch(/ePset_GeographicCRS/);
    } finally { model.close(); }
  });

  it('a replace deletes, and lists, a set the reader ignored, so update works after it (#12262)', async () => {
    const model = await open('IFC4', `${WITH_CONTEXT}
#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2500000.),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePSet_MapConversion',$,(#10));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);
#20=IFCPROPERTYSINGLEVALUE('FirstCoordinate',$,IFCLENGTHMEASURE(2600000.),$);
#21=IFCPROPERTYSINGLEVALUE('SecondCoordinate',$,IFCLENGTHMEASURE(1200000.),$);
#23=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePset_RigidOperation',$,(#20,#21));
#24=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#23);`);
    try {
      const result = model.bim.georef.set({ ...VALID, replace: true });
      expect(result.removed.join(' ')).toMatch(/ePset_RigidOperation/);
      expect(() => model.bim.georef.update({ MapConversion: { Eastings: 2600010 } })).not.toThrow();
    } finally { model.close(); }
  });

  it('creating a set the reader ignores through the generic API leaves the reading trusted (#12262)', async () => {
    const { store } = await parseModel(step('IFC4', `${WITH_CONTEXT}
#10=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(2600000.),$);
#13=IFCPROPERTYSET('2If4Y3Lpv6dgTDkC5x_dnr',$,'ePSet_MapConversion',$,(#10));
#14=IFCRELDEFINESBYPROPERTIES('3eMryiQHj84vNzfI1G88R1',$,$,$,(#6),#13);
#20=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#21=IFCPROPERTYSET('27AKTMp8j58fBEhvkJkcNJ',$,'ePSet_ProjectedCRS',$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0AUnylrXbCLgALz5UN_kQ2',$,$,$,(#6),#21);`), { disableWorkerScan: true });
    const backend = new HeadlessBackend(store, 'm.ifc', 'model');
    const bim = new BimContext({ backend });
    backend.ensureEditor().getMutationView().createEntity('IfcPropertySet', ['1VQ9wAx1j4Bh3OB5NYQuhQ', null, 'ePset_GeographicCRS', null, []]);
    expect(bim.georef.get().untrusted).toBeUndefined();
  });

  it('refuses an update with nothing in it, or with an attribute it does not know', async () => {
    const model = await open('IFC4', WITH_CONTEXT);
    try {
      model.bim.georef.set(VALID);
      expect(refusal(() => model.bim.georef.update({})).code).toBe('MISSING_INPUT');
      const typo = refusal(() => model.bim.georef.update({ MapConversion: { Easting: 5 } as never }));
      expect(typo.code).toBe('INVALID_INPUT');
      expect(typo.missing).toEqual(['MapConversion.Easting']);
    } finally { model.close(); }
  });

  it('refuses an IFC2X3 write when there are two IfcSites to choose from', async () => {
    const model = await open('IFC2X3', `${WITH_CONTEXT}
#7=IFCSITE('2Pbuu0tu59NfhrTsztVBK1',$,'Site 2',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`);
    try {
      expect(refusedCleanly(model, () => model.bim.georef.set(VALID)).code).toBe('AMBIGUOUS');
    } finally { model.close(); }
  });

  it('refuses an IFC2X3 write when there is no IfcSite', async () => {
    const model = await open('IFC2X3', NO_CONTEXT);
    try {
      const err = refusedCleanly(model, () => model.bim.georef.set(VALID));
      expect(err.code).toBe('NO_ANCHOR');
      expect(err.missing).toEqual(['IfcSite']);
    } finally { model.close(); }
  });

  it.each(['IFC4X3_RC4', 'IFC4X3_RC1', 'IFC4'])('refuses FactorX/Y/Z on a %s file, whose schema does not declare IfcMapConversionScaled', async (fileSchema) => {
    const model = await open(fileSchema, WITH_CONTEXT);
    try {
      const err = refusedCleanly(model, () => model.bim.georef.set({
        ...VALID,
        MapConversion: { ...VALID.MapConversion, FactorX: 1, FactorY: 1, FactorZ: 1 },
      }));
      expect(err.code).toBe('UNSUPPORTED_SCHEMA');
      expect(err.message).toContain(fileSchema);
      expect(err.missing).toEqual(['MapConversion.FactorX', 'MapConversion.FactorY', 'MapConversion.FactorZ']);
    } finally { model.close(); }
  });

  it('accepts FactorX/Y/Z on an IFC4X3_ADD2 file', async () => {
    const model = await open('IFC4X3_ADD2', WITH_CONTEXT);
    try {
      model.bim.georef.set({ ...VALID, MapConversion: { ...VALID.MapConversion, FactorX: 1, FactorY: 1, FactorZ: 1 } });
      expect(String(model.bim.export.ifc())).toMatch(/=IFCMAPCONVERSIONSCALED\(/);
    } finally { model.close(); }
  });

  it('fails an export the exporter could only write without part of the georeferencing', async () => {
    // IFC4X3 -> IFC4: the target does not declare IfcMapConversionScaled, so
    // the exporter writes the conversion without its factors and warns. The
    // SDK must not hand that file back as if it carried the write.
    const model = await open('IFC4X3_ADD2', WITH_CONTEXT);
    try {
      model.bim.georef.set({ ...VALID, MapConversion: { ...VALID.MapConversion, FactorX: 0.9, FactorY: 0.9, FactorZ: 1 } });
      expect(() => model.bim.export.ifc(undefined, { schema: 'IFC4' })).toThrow(/georeferencing.*IfcMapConversionScaled/s);
      expect(String(model.bim.export.ifc())).toMatch(/=IFCMAPCONVERSIONSCALED\(/);
    } finally { model.close(); }
  });

  it('is not available on a backend without store access', async () => {
    const bim = new BimContext({ backend: {} as never });
    expect(() => bim.georef.get()).toThrow(/not available on this backend/);
  });
});
