/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `extractAllEntityAttributes` names attributes across the bundled schema union,
 * not through the IFC4 codegen pin alone.
 *
 * The pin answers an **empty** attribute list for the 251 classes it does not
 * carry — the IFC2X3 ones IFC4 dropped and the whole IFC4X3 infrastructure
 * vocabulary. Empty, not wrong: every caller that looks an attribute up by name
 * finds nothing and cannot distinguish that from an unset slot. The three
 * callers that hurt are the model-diff fingerprint adapters, the IDS
 * `PredefinedType` facet and the viewer's PredefinedType display, all of which
 * silently answered "no PredefinedType" for every IFC4.3 infrastructure element.
 *
 * Both halves are asserted, because the fix is only safe if the second holds:
 * the union must ADD classes without moving the answer for a class the pin
 * already knew — a diff fingerprint is derived from these names, so a changed
 * answer on an IFC4 class would move every hash in every stored identity map.
 *
 * A class IFC4 and IFC4X3 both carry is named in the file's own schema
 * (#13101): IFC4X3 appended `PredefinedType` to `IfcAnnotation`, and naming it
 * through the IFC4 pin dropped that slot on every IFC4X3 file. IFC2X3 keeps the
 * IFC4 names, whose `PredefinedType` is what its ShapeType / CompositionType
 * slots carry.
 */

import { describe, expect, it } from 'vitest';
import { extractAllEntityAttributes } from './columnar-parser.js';
import { IfcParser } from './index.js';

function stepModel(schema: string, records: string[]): string {
  return [
    'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('m','2026',(''),(''),'','','');",
    `FILE_SCHEMA(('${schema}'));`, 'ENDSEC;', 'DATA;', ...records, 'ENDSEC;', 'END-ISO-10303-21;', '',
  ].join('\n');
}

const IFC4X3_MODEL = stepModel('IFC4X3', [
  `#1= IFCPROJECT('0PROJ00000000000000000',$,'Proj',$,$,$,$,$,$);`,
  `#50= IFCCOURSE('0COUR00000000000000000',$,'Base course',$,$,$,$,'c1',.PAVING.);`,
  `#51= IFCSIGNAL('0SIGN00000000000000000',$,'Signal',$,$,$,$,'s1',.VISUAL.);`,
  `#52= IFCBUILDINGELEMENTPROXY('0PROX00000000000000000',$,'Marker',$,$,$,$,'x1',.ELEMENT.);`,
  `#53= IFCANNOTATION('0Dim00000000000000002',$,'D2',$,$,$,$,.DIMENSION.);`,
  `#54= IFCPROPERTYSINGLEVALUE('Width','spec',IFCLENGTHMEASURE(0.5),$);`,
]);

const IFC4_MODEL = stepModel('IFC4', [
  `#1= IFCPROJECT('0PROJ00000000000000000',$,'Proj',$,$,$,$,$,$);`,
  `#50= IFCCOURSE('0COUR00000000000000000',$,'Base course',$,$,$,$,'c1',.PAVING.);`,
  `#53= IFCANNOTATION('0Dim00000000000000002',$,'D2',$,'dim',$,$);`,
  `#54= IFCPROPERTYSINGLEVALUE('Width','desc',IFCLENGTHMEASURE(0.5),$);`,
]);

const IFC2X3_MODEL = stepModel('IFC2X3', [
  `#52= IFCBUILDINGELEMENTPROXY('0PROX00000000000000000',$,'Marker',$,$,$,$,'x1',.ELEMENT.);`,
  `#55= IFCROOF('0ROOF00000000000000000',$,'Roof',$,$,$,$,'r1',.FLAT_ROOF.);`,
]);

async function attributesById(model = IFC4X3_MODEL, ids = [50, 51, 52, 53, 54]): Promise<Map<number, Map<string, unknown>>> {
  const bytes = new TextEncoder().encode(model);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer);
  const byId = new Map<number, Map<string, unknown>>();
  for (const id of ids) {
    byId.set(
      id,
      new Map(extractAllEntityAttributes(store, id).map((a) => [a.name, a.value])),
    );
  }
  return byId;
}

describe('extractAllEntityAttributes across the bundled schema union', () => {
  it('names PredefinedType on IFC4X3-only classes the IFC4 pin does not carry', async () => {
    const byId = await attributesById();

    // IfcCourse and IfcSignal exist only in IFC4X3. Before the union lookup
    // these entities produced NO attributes at all, so `PredefinedType` was
    // absent and a diff could not see it change.
    expect(byId.get(50)?.get('PredefinedType')).toBe('PAVING');
    expect(byId.get(51)?.get('PredefinedType')).toBe('VISUAL');
  });

  it('still names Name and Tag on those classes, at the right positions', async () => {
    const byId = await attributesById();

    expect(byId.get(50)?.get('Name')).toBe('Base course');
    expect(byId.get(50)?.get('Tag')).toBe('c1');
  });

  it('leaves a pinned IFC4 class answering exactly as before', async () => {
    const byId = await attributesById();

    // `IfcBuildingElementProxy` is in the pin, so the union must not be
    // consulted at all and this answer must be the pre-existing one.
    expect(byId.get(52)?.get('PredefinedType')).toBe('ELEMENT');
    expect(byId.get(52)?.get('Name')).toBe('Marker');
    expect(byId.get(52)?.get('Tag')).toBe('x1');
  });

  it('names IFC4X3 slots on a class IFC4 also has, from the file schema (#13101)', async () => {
    const byId = await attributesById();

    // IFC4 `IfcAnnotation` has 7 attributes; IFC4X3 appends PredefinedType.
    expect(byId.get(53)?.get('PredefinedType')).toBe('DIMENSION');
    expect(byId.get(53)?.get('Name')).toBe('D2');
    // IFC4X3 renamed IfcProperty.Description to Specification.
    expect(byId.get(54)?.get('Specification')).toBe('spec');
    expect(byId.get(54)?.has('Description')).toBe(false);
  });

  it('leaves an IFC4 file named exactly as the IFC4 schema says (#13101)', async () => {
    const byId = await attributesById(IFC4_MODEL, [53, 54]);

    expect([...(byId.get(53)?.entries() ?? [])]).toEqual([['Name', 'D2'], ['ObjectType', 'dim']]);
    expect(byId.get(54)?.get('Description')).toBe('desc');
    expect(byId.get(54)?.has('Specification')).toBe(false);
  });

  it('falls back to the union for a class the file schema lacks (#13101)', async () => {
    const byId = await attributesById(IFC4_MODEL, [50]);

    // IfcCourse is IFC4X3-only, so an IFC4-declared file names it from the union.
    expect(byId.get(50)?.get('PredefinedType')).toBe('PAVING');
  });

  it('keeps the IFC4 PredefinedType name on IFC2X3 records (#13101)', async () => {
    const byId = await attributesById(IFC2X3_MODEL, [52, 55]);

    // IFC2X3 CompositionType / ShapeType carry what IFC4 calls PredefinedType.
    expect(byId.get(52)?.get('PredefinedType')).toBe('ELEMENT');
    expect(byId.get(55)?.get('PredefinedType')).toBe('FLAT_ROOF');
  });
});
