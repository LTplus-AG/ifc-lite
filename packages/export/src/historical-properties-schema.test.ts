/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { Ifc5Exporter } from './ifc5-exporter.js';
import { analyzeConversionLoss } from './schema-conversion-loss-report.js';
import { MergedExporter } from './merged-exporter.js';
import { inverseRules } from './merged-inverse-claims.js';
import { DELETED_SUBTYPES } from './schema-converter-attr-maps.js';
import { readCarrierSets, SourceRecords } from './schema-converter-structural-source.js';
import { resolveMissingEnumMember } from './schema-enum-policy.js';
import { OMIT_ON_UPGRADE, WITHHOLDABLE_UNROOTED_TYPES } from './schema-untranslatable.js';
import { StepExporter } from './step-exporter.js';

const DEFAULT_CASES = process.env.IFC_PROPERTIES_DEEP === '1' ? 128 : 16;
const BASE_SEED = 0x1fc10303;

function createRng(seed: number) {
  let state = seed >>> 0;
  return {
    nextU32(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    },
    int(min: number, maxInclusive: number): number {
      return min + (this.nextU32() % (maxInclusive - min + 1));
    },
    pick<T>(items: readonly T[]): T {
      return items[this.nextU32() % items.length]!;
    },
  };
}

function makeStep(schema: 'IFC2X3' | 'IFC4', body: string): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('m.ifc','2026-01-01',('Author'),('Org'),'Pre','Sys','Auth');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
}

function toBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

describe('historical regression properties (@ifc-lite/export — schema conversion and multi-model merge)', () => {
  // #10717: an unread grouping anywhere prevents safe SharedPlacement reconstruction.
  it('reports SharedPlacement loss if any grouping has an unread member', async () => {
    const parser = new IfcParser();
    const rng = createRng(BASE_SEED ^ 0x10717);
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const groups = [['#20'], ['#21']];
      const broken = i % 2 === 1;
      const group = groups[rng.int(0, 1)]!;
      if (broken) group.splice(rng.int(0, 1), 0, rng.pick(['$', '42', "'unknown'"]));
      const step = makeStep('IFC4', [
        "#5=IFCPROJECT('0000000000000000000005',$,'P',$,$,$,$,$,$);",
        '#7=IFCCARTESIANPOINT((0.,0.,0.));',
        '#8=IFCAXIS2PLACEMENT3D(#7,$,$);',
        '#9=IFCLOCALPLACEMENT($,#8);',
        "#20=IFCSTRUCTURALCURVEMEMBER('0XciGbSFPUkgAKmWK4M6tc',$,'M',$,$,#9,$,.RIGID_JOINED_MEMBER.,$);",
        "#21=IFCSTRUCTURALPOINTCONNECTION('1IIB7Cy$HI3REa9CT8boqX',$,'N',$,$,#9,$,$,$);",
        "#30=IFCSTRUCTURALANALYSISMODEL('3rBQGmCZHSd9Yn0gS5NyiS',$,'Model',$,$,.LOADING_3D.,$,$,$,#9);",
        ...groups.map((ids, j) =>
          `#${31 + j}=IFCRELASSIGNSTOGROUP('${j}rjQw6HYfMHPFWRTOSlRaA',$,$,$,(${ids.join(',')}),$,#30);`),
      ].join('\n'));
      const store = await parser.parseColumnar(toBuffer(step));
      const report = analyzeConversionLoss(store, 'IFC4', 'IFC2X3');
      const losses = report.entries.filter(e => e.expressIds.includes(30)).flatMap(e => e.droppedAttributes);
      expect(losses.includes('SharedPlacement')).toBe(broken);
    }
  });

  // #7804: composing a viewer shift with the WASM rebase must restore IFC world coordinates once.
  it('exports the same IFCX triangle after splitting its world offset between render frames', async () => {
    const step = makeStep('IFC4', [
      "#5=IFCPROJECT('0000000000000000000005',$,'P',$,$,$,$,$,$);",
      "#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,.STANDARD.);",
    ].join('\n'));
    const store = await new IfcParser().parseColumnar(toBuffer(step));
    const rng = createRng(BASE_SEED ^ 0x7804);
    const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } };
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const x = rng.int(-5000000, 5000000) + 0.25;
      const y = rng.int(-5000000, 5000000) + 0.5;
      const z = rng.int(-100, 100);
      const shift = { x: rng.int(-100, 100), y: rng.int(-100, 100), z: rng.int(-100, 100) };
      const exporter = new Ifc5Exporter(store, {
        meshes: [{
          expressId: 1, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
          color: [1, 1, 1, 1],
        }],
        totalVertices: 3, totalTriangles: 1,
        coordinateInfo: {
          originShift: shift, wasmRtcOffset: { x: x - shift.x, y: y + shift.z, z: z - shift.y },
          hasLargeCoordinates: true, originalBounds: bounds, shiftedBounds: bounds,
        },
      });
      const file: { data: { attributes?: { 'usd::usdgeom::mesh'?: { points: number[][] } } }[] } =
        JSON.parse(exporter.export({ onlyTreeEntities: false }).content);
      const points = file.data.flatMap(n => n.attributes?.['usd::usdgeom::mesh']?.points ?? []);
      expect(points).toEqual([[x, y, z], [x + 1, y, z], [x, y, z + 1]]);
    }
  });

  // #5118: IFC4 IfcMaterialProfileSet family converts cleanly to IFC2X3 without throwing.
  it('downgrades IFC4 IfcMaterialProfileSet associations cleanly to IFC2X3', async () => {
    const rng = createRng(BASE_SEED ^ 0x5118);
    const parser = new IfcParser();
    for (const type of [
      'IFCMATERIALPROFILE',
      'IFCMATERIALPROFILESET',
      'IFCMATERIALPROFILESETUSAGE',
      'IFCMATERIALPROFILESETUSAGETAPERING',
    ]) {
      expect(WITHHOLDABLE_UNROOTED_TYPES.has(type)).toBe(true);
    }
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const matName = `Steel_${rng.int(1, 999)}`;
      const width = rng.int(100, 400);
      const depth = rng.int(100, 400);
      const step = makeStep(
        'IFC4',
        [
          "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
          "#10=IFCBEAM('0000000000000000000010',$,'Beam',$,$,$,$,$,.BEAM.);",
          `#20=IFCMATERIAL('${matName}',$,$);`,
          `#21=IFCRECTANGLEPROFILEDEF(.AREA.,'Rect',$,${width}.,${depth}.);`,
          "#22=IFCMATERIALPROFILE('Main',$,#20,#21,$,$);",
          "#23=IFCMATERIALPROFILESET('ProfSet',$,(#22),$);",
          '#24=IFCMATERIALPROFILESETUSAGE(#23,5,$);',
          "#25=IFCRELASSOCIATESMATERIAL('0000000000000000000025',$,$,$,(#10),#24);",
        ].join('\n'),
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const exporter = new StepExporter(store);
      const out = new TextDecoder().decode(exporter.export({ schema: 'IFC2X3' }).content);
      expect(out).toContain("FILE_SCHEMA(('IFC2X3'))");
      expect(out).not.toContain('IFCMATERIALPROFILESET');
    }
  });

  // #11661: IFC2X3 -> IFC4 upgrades IfcElectricalCircuit to IfcDistributionCircuit
  // and omits retired unrooted IFC2X3 property definitions cleanly.
  it('upgrades retired IFC2X3 circuits and omits retired property definitions on IFC4 upgrade', async () => {
    const rng = createRng(BASE_SEED ^ 0x11661);
    const parser = new IfcParser();
    expect(DELETED_SUBTYPES.get('IFCELECTRICALCIRCUIT')).toBe('IFCDISTRIBUTIONCIRCUIT');
    for (const retired of [
      'IFCELECTRICALBASEPROPERTIES',
      'IFCENERGYPROPERTIES',
      'IFCFLUIDFLOWPROPERTIES',
      'IFCSERVICELIFEFACTOR',
      'IFCSOUNDPROPERTIES',
      'IFCSOUNDVALUE',
      'IFCSPACETHERMALLOADPROPERTIES',
    ]) {
      expect(OMIT_ON_UPGRADE.has(retired)).toBe(true);
    }
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const circuitName = `Circuit_${rng.int(1, 999)}`;
      const step = makeStep(
        'IFC2X3',
        [
          "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
          `#10=IFCELECTRICALCIRCUIT('0000000000000000000010',$,'${circuitName}',$,'Power');`,
        ].join('\n'),
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const exporter = new StepExporter(store);
      const out = new TextDecoder().decode(exporter.export({ schema: 'IFC4' }).content);
      expect(out).toContain('IFCDISTRIBUTIONCIRCUIT(');
      expect(out).not.toContain('IFCELECTRICALCIRCUIT(');
    }
  });

  // #10862: enum policy maps missing enum members on renamed/shortened IFC2X3
  // slots (e.g. DistributionPointFunction -> UserDefinedFunction) to USERDEFINED
  // with companion label slot, or NOTDEFINED when USERDEFINED is unavailable.
  it('reconciles missing enum members to USERDEFINED with shortened IFC2X3 label slots or NOTDEFINED', () => {
    const rng = createRng(BASE_SEED ^ 0x10862);
    const pairs: Array<[string, string]> = [
      ['DistributionPointFunction', 'UserDefinedFunction'],
      ['ObjectiveQualifier', 'UserDefinedQualifier'],
      ['PredefinedType', 'ObjectType'],
      ['PredefinedType', 'ElementType'],
    ];
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const [enumSlot, labelSlot] = rng.pick(pairs);
      const attrs = [
        { name: 'GlobalId', type: 'IfcGloballyUniqueId', optional: false },
        { name: labelSlot, type: 'IfcLabel', optional: true },
        { name: enumSlot, type: 'IfcTestEnum', optional: true },
      ];
      const withUserDefined = resolveMissingEnumMember(attrs, 2, ['DISTRIBUTIONBOARD', 'USERDEFINED', 'NOTDEFINED']);
      expect(withUserDefined).toEqual({ kind: 'userdefined', labelIndex: 1 });

      const withoutUserDefined = resolveMissingEnumMember(attrs, 2, ['A', 'B', 'NOTDEFINED']);
      expect(withoutUserDefined).toEqual({ kind: 'notdefined' });
    }
  });

  // #10725: structural carrier property sets are read in full or not at all;
  // an unreadable property member or non-reference related entry yields empty props.
  it('readCarrierSets reads structural carrier property sets atomically (full or empty)', async () => {
    const rng = createRng(BASE_SEED ^ 0x10725);
    const parser = new IfcParser();
    const cases = process.env.IFC_PROPERTIES_DEEP === '1' ? 48 : 12;
    for (let i = 0; i < cases; i++) {
      const carrierName = `Pset_Carrier_${rng.int(1, 99)}`;
      const completeStep = makeStep(
        'IFC4',
        [
          "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
          "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,.STANDARD.);",
          "#20=IFCPROPERTYSINGLEVALUE('Alpha',$,IFCREAL(1.),$);",
          "#21=IFCPROPERTYSINGLEVALUE('Beta',$,IFCREAL(2.),$);",
          `#22=IFCPROPERTYSET('0000000000000000000022',$,'${carrierName}',$,(#20,#21));`,
          "#23=IFCRELDEFINESBYPROPERTIES('0000000000000000000023',$,$,$,(#10),#22);",
        ].join('\n'),
      );
      const goodStore = await parser.parseColumnar(toBuffer(completeStep));
      const goodSets = readCarrierSets(new SourceRecords(goodStore), carrierName);
      expect(goodSets).toHaveLength(1);
      expect(goodSets[0]!.props.size).toBe(2);

      // Corrupt either a property reference (dangling #999) or related objects list ($).
      const corruptStep = i % 2 === 0
        ? completeStep.replace('(#20,#21)', '(#20,#999)')
        : completeStep.replace('(#10),#22', '(#10,$),#22');
      const badStore = await parser.parseColumnar(toBuffer(corruptStep));
      const badSets = readCarrierSets(new SourceRecords(badStore), carrierName);
      expect(badSets).toHaveLength(1);
      expect(badSets[0]!.props.size).toBe(0);
    }
  });

  // #13036: MergedExporter withholds orphaned property members when two models
  // share a unified property set GlobalId.
  it('MergedExporter withholds orphaned members of unified property sets', async () => {
    const rng = createRng(BASE_SEED ^ 0x13036);
    const parser = new IfcParser();
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const psetGuid = `3UnifPset000000000${String(1000 + i)}`;
      const propName = `SharedProp_${rng.int(1, 999)}`;
      const propVal = `Val_${rng.int(1, 999)}`;
      const makeModel = (wallGuid: string, wallName: string, relGuid: string) =>
        makeStep(
          'IFC4',
          [
            "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
            `#10=IFCWALL('${wallGuid}',$,'${wallName}',$,$,$,$,$,.STANDARD.);`,
            `#20=IFCPROPERTYSINGLEVALUE('${propName}',$,IFCLABEL('${propVal}'),$);`,
            `#21=IFCPROPERTYSET('${psetGuid}',$,'Pset_Shared',$,(#20));`,
            `#22=IFCRELDEFINESBYPROPERTIES('${relGuid}',$,$,$,(#10),#21);`,
          ].join('\n'),
        );
      const s1 = await parser.parseColumnar(toBuffer(makeModel('1WallGuid0000000000001', 'WallA', '1RelGuid00000000000001')));
      const s2 = await parser.parseColumnar(toBuffer(makeModel('2WallGuid0000000000002', 'WallB', '2RelGuid00000000000002')));
      const merged = new MergedExporter([
        { id: 'm1', name: 'm1', dataStore: s1 },
        { id: 'm2', name: 'm2', dataStore: s2 },
      ]).export({ schema: 'IFC4', projectStrategy: 'keep-first' });
      const text = new TextDecoder().decode(merged.content);
      const singleValueCount = (text.match(/IFCPROPERTYSINGLEVALUE\(/g) ?? []).length;
      const psetCount = (text.match(/IFCPROPERTYSET\(/g) ?? []).length;
      expect(psetCount).toBe(1);
      expect(singleValueCount).toBe(1);
    }
  });

  // #6044: inverseRules covers every shared single-valued element relationship
  // inverse with exact slot assignments, and MergedExporter keeps at most one
  // spatial containment relationship for a unified element across merged models.
  it('enforces single-valued element relationship rules and deduplicates merged containment', async () => {
    const rng = createRng(BASE_SEED ^ 0x6044);
    const expectedSlots: ReadonlyArray<[string, number, number]> = [
      ['IFCRELCONTAINEDINSPATIALSTRUCTURE', 4, 5],
      ['IFCRELVOIDSELEMENT', 5, 4],
      ['IFCRELFILLSELEMENT', 5, 4],
      ['IFCRELPROJECTSELEMENT', 5, 4],
      ['IFCRELCOVERSSPACES', 5, 4],
      ['IFCRELFLOWCONTROLELEMENTS', 4, 5],
      ['IFCRELCONNECTSPORTS', 4, 5],
      ['IFCRELSERVICESBUILDINGS', 4, 5],
    ];
    for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3'] as const) {
      const table = inverseRules(schema);
      for (const [relType, claimed, partner] of expectedSlots) {
        const rules = table.get(relType) ?? [];
        expect(rules.some((r) => r.claimed === claimed && r.partner === partner)).toBe(true);
      }
    }

    const parser = new IfcParser();
    const cases = process.env.IFC_PROPERTIES_DEEP === '1' ? 32 : 8;
    for (let i = 0; i < cases; i++) {
      const wallGuid = `4UnifWall000000000${String(1000 + i)}`;
      const makeModel = (storeyGuid: string, storeyName: string, relGuid: string) =>
        makeStep(
          'IFC4',
          [
            "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
            `#2=IFCBUILDINGSTOREY('${storeyGuid}',$,'${storeyName}',$,$,$,$,$,.ELEMENT.,${rng.int(0, 9) * 3}.);`,
            `#10=IFCWALL('${wallGuid}',$,'SharedWall',$,$,$,$,$,.STANDARD.);`,
            `#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('${relGuid}',$,$,$,(#10),#2);`,
          ].join('\n'),
        );
      const s1 = await parser.parseColumnar(toBuffer(makeModel(`1Storey0000000000${String(1000 + i)}`, 'L1', `1ContRel000000000${String(1000 + i)}`)));
      const s2 = await parser.parseColumnar(toBuffer(makeModel(`2Storey0000000000${String(1000 + i)}`, 'L2', `2ContRel000000000${String(1000 + i)}`)));
      const merged = new MergedExporter([
        { id: 'm1', name: 'm1', dataStore: s1 },
        { id: 'm2', name: 'm2', dataStore: s2 },
      ]).export({ schema: 'IFC4', projectStrategy: 'keep-first' });
      const text = new TextDecoder().decode(merged.content);
      const containmentCount = (text.match(/IFCRELCONTAINEDINSPATIALSTRUCTURE\(/g) ?? []).length;
      expect(containmentCount).toBe(1);
    }
  });

  // #11584: material set resolution skips any number of members created in the
  // overlay and subsequently deleted (tombstoned), resolving the surviving material.
  it('resolves a material set past created-then-deleted overlay members on IFC2X3 downgrade', async () => {
    const rng = createRng(BASE_SEED ^ 0x11584);
    const parser = new IfcParser();
    const cases = process.env.IFC_PROPERTIES_DEEP === '1' ? 32 : 8;
    for (let i = 0; i < cases; i++) {
      const matName = `LiveMat_${rng.int(1, 999)}`;
      const psetName = `Pset_Mat_${i}_${rng.int(10, 99)}`;
      const thick = (rng.int(1, 5) * 0.1).toFixed(1);
      const deletedCount = rng.int(1, 3);
      const step = makeStep(
        'IFC4',
        [
          "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
          `#8=IFCMATERIAL('${matName}',$,$);`,
          "#9=IFCMATERIAL('OtherMat',$,$);",
          `#10=IFCMATERIALLAYER(#8,${thick},$,$,$,$,$);`,
          "#13=IFCMATERIALLAYERSET((#10),'Wall',$,$);",
          `#6=IFCPROPERTYSINGLEVALUE('Density',$,IFCREAL(${rng.int(1000, 3000)}.),$);`,
          `#5=IFCMATERIALPROPERTIES('${psetName}',$,(#6),#13);`,
        ].join('\n'),
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const view = new MutablePropertyView(store.properties, 'm1');
      const editor = new StoreEditor(store, view);
      const createdIds: number[] = [];
      for (let d = 0; d < deletedCount; d++) {
        createdIds.push(
          editor.addEntity('IfcMaterialLayer', ['#9', 0.1 * (d + 1), null, null, null, null, null]).expressId,
        );
      }
      const refs = i % 2 === 0
        ? ['#10', ...createdIds.map((id) => `#${id}`)]
        : [...createdIds.map((id) => `#${id}`), '#10'];
      editor.setPositionalAttribute(13, 0, refs);
      for (const id of createdIds) editor.removeEntity(id);
      const exporter = new StepExporter(store, view);
      const out = new TextDecoder().decode(exporter.export({ schema: 'IFC2X3', applyMutations: true }).content);
      expect(out).toContain("FILE_SCHEMA(('IFC2X3'))");
      expect(out).toContain(`#8=IFCMATERIAL('${matName}');`);
      expect(out).toContain(`#5=IFCEXTENDEDMATERIALPROPERTIES(#8,(#6),$,'${psetName}');`);
    }
  });
});
