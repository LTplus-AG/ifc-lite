/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  extractAllEntityAttributes,
  extractEntityAttributesOnDemand,
  extractMaterialPropertiesOnDemand,
  extractMaterialsOnDemand,
  IfcInputError,
  IfcParser,
  isKnownType,
  parseAuto,
  parseSourceHeader,
  RelationshipExtractor,
  resolveEntityNameAlias,
  type IfcEntity,
} from './index.js';
import { asString } from './cost-reader.js';
import { LazyMembership } from './compact-entity-index-membership.js';
import { IFC_SUBTYPES } from './query-backend-maps.js';
import { onShape, shapeCentre } from './structural-glyph-stations.js';
import type { ItemShape, Vec3 } from './structural-item-geometry.js';

const DEFAULT_CASES = process.env.IFC_PROPERTIES_DEEP === '1' ? 512 : 32;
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
    bool(): boolean {
      return (this.nextU32() & 1) === 1;
    },
  };
}

function makeStep(schema: 'IFC2X3' | 'IFC4' | 'IFC4X3', body: string, fileName = "FILE_NAME('m.ifc','2026-01-01',('Author'),('Org'),'Pre','Sys','Auth');"): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    fileName,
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

describe('historical regression properties (@ifc-lite/parser)', () => {
  // #13119, #3178: IFC2X3 records report IFC2X3 attribute slot names alongside
  // the PredefinedType alias, and misspelled aliases never shadow IFC2X3 entities.
  it('names IFC2X3 records in IFC2X3 layout with PredefinedType alias and exact type spelling', async () => {
    const rng = createRng(BASE_SEED ^ 0x13119);
    const parser = new IfcParser();
    const cases = [
      {
        entity: 'IFCROOF',
        slot: 'ShapeType',
        tokens: ['FLAT_ROOF', 'SHED_ROOF', 'GABLE_ROOF', 'HIP_ROOF'],
        build: (id: number, tok: string) =>
          `#${id}=IFCROOF('0000000000000000000001',$,'Roof-${id}','Desc','Obj',$,$,'Tag',.${tok}.);`,
      },
      {
        entity: 'IFCBUILDINGELEMENTPROXY',
        slot: 'CompositionType',
        tokens: ['COMPLEX', 'ELEMENT', 'PARTIAL'],
        build: (id: number, tok: string) =>
          `#${id}=IFCBUILDINGELEMENTPROXY('0000000000000000000002',$,'Proxy-${id}','Desc','Obj',$,$,'Tag',.${tok}.);`,
      },
      {
        entity: 'IFCELECTRICDISTRIBUTIONPOINT',
        slot: 'DistributionPointFunction',
        tokens: ['ALARMPANEL', 'CONSUMERUNIT', 'SWITCHBOARD'],
        build: (id: number, tok: string) =>
          `#${id}=IFCELECTRICDISTRIBUTIONPOINT('0000000000000000000003',$,'Panel-${id}','Desc','Obj',$,$,'Tag',.${tok}.,$);`,
      },
    ];

    expect(isKnownType('IfcElectricDistributionPoint')).toBe(true);
    expect(resolveEntityNameAlias('IFCELECTRICALDISTRIBUTIONPOINT')).toBe('IFCELECTRICALDISTRIBUTIONPOINT');

    for (let i = 0; i < DEFAULT_CASES; i++) {
      const spec = rng.pick(cases);
      const token = rng.pick(spec.tokens);
      const id = 10 + i;
      const step = makeStep('IFC2X3', `#1=IFCPROJECT('0000000000000000000000',$,'P',$,$,$,$,$,$);\n${spec.build(id, token)}`);
      const store = await parser.parseColumnar(toBuffer(step));
      const attrs = extractAllEntityAttributes(store, id);
      const byName = new Map(attrs.map((a) => [a.name, a.value]));
      expect(byName.get(spec.slot)).toBe(token);
      expect(byName.get('PredefinedType')).toBe(token);
    }
  });

  // #12596: material properties retain their own declared IfcUnit symbol.
  it('material properties preserve their own declared Unit symbol', async () => {
    const rng = createRng(BASE_SEED ^ 0x12596);
    const parser = new IfcParser();
    const units = [
      { decl: 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)', symbol: 'mm' },
      { decl: 'IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.)', symbol: 'kg' },
      { decl: 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)', symbol: 'm' },
      { decl: 'IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.)', symbol: '°C' },
    ];
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const unitSpec = rng.pick(units);
      const val = rng.int(1, 500) + 0.5;
      const propName = `ThermalProp_${i}`;
      const step = makeStep(
        'IFC4',
        [
          "#1=IFCPROJECT('0000000000000000000000',$,'P',$,$,$,$,$,$);",
          "#10=IFCWALL('0000000000000000000010',$,'Wall',$,$,$,$,$,.STANDARD.);",
          `#20=IFCMATERIAL('Mat-${i}',$,'Concrete');`,
          "#21=IFCRELASSOCIATESMATERIAL('0000000000000000000021',$,'Rel',$,(#10),#20);",
          `#30=${unitSpec.decl};`,
          `#31=IFCPROPERTYSINGLEVALUE('${propName}',$,IFCREAL(${val}),#30);`,
          `#32=IFCMATERIALPROPERTIES('Pset_Material_${i}',$,(#31),#20);`,
        ].join('\n'),
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const groups = extractMaterialPropertiesOnDemand(store, 10);
      expect(groups.length).toBeGreaterThanOrEqual(1);
      const prop = groups
        .flatMap((g) => g.psets)
        .flatMap((p) => p.properties)
        .find((p) => p.name === propName);
      expect(prop).toBeDefined();
      expect(prop?.unit).toBe(unitSpec.symbol);
    }
  });

  // #12230: parseAuto refuses STEP files whose DATA section contains non-empty
  // unreadable garbage, while keeping a legitimately empty DATA section valid.
  it('refuses STEP DATA sections with unreadable content while allowing empty DATA', async () => {
    const rng = createRng(BASE_SEED ^ 0x12230);
    const garbageTokens = [
      '#1=NOT_A_VALID_ENTITY_WITHOUT_PARENS;',
      'GARBAGE_LINE_WITHOUT_HASH',
      '#abc=IFCWALL();',
      '###broken###;',
    ];
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const lineCount = rng.int(1, 3);
      const lines = Array.from({ length: lineCount }, () => rng.pick(garbageTokens)).join('\n');
      const badStep = makeStep('IFC4', lines);
      await expect(parseAuto(toBuffer(badStep))).rejects.toThrow(IfcInputError);
    }
    const emptyStep = makeStep('IFC4', '');
    const parsedEmpty = await parseAuto(toBuffer(emptyStep));
    expect(parsedEmpty.format).toBe('ifc');
  });

  // #7409: extractEntityAttributesOnDemand resolves entities stored in the
  // deferred entity index identically to primary-indexed entities.
  it('extractEntityAttributesOnDemand resolves deferred-index entities identically', async () => {
    const rng = createRng(BASE_SEED ^ 0x7409);
    const parser = new IfcParser();
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const id = 100 + i;
      const name = `Wall_${rng.int(1, 9999)}`;
      const desc = `Desc_${rng.int(1, 9999)}`;
      const objType = `Type_${rng.int(1, 9999)}`;
      const tag = `Tag_${rng.int(1, 9999)}`;
      const guid = `000000000000000000${String(1000 + i)}`;
      const step = makeStep(
        'IFC4',
        [
          "#1=IFCPROJECT('0000000000000000000000',$,'P',$,$,$,$,$,$);",
          `#${id}=IFCWALL('${guid}',$,'${name}','${desc}','${objType}',$,$,'${tag}',.STANDARD.);`,
        ].join('\n'),
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const direct = extractEntityAttributesOnDemand(store, id);
      const ref = store.entityIndex.byId.get(id);
      expect(ref).toBeDefined();

      // Move entity ref into deferredEntityIndex to simulate deferred-index lookup.
      const deferredStore = {
        ...store,
        entityIndex: { ...store.entityIndex, byId: new Map() },
        deferredEntityIndex: new Map([[id, ref!]]),
      };
      const deferred = extractEntityAttributesOnDemand(deferredStore, id);
      expect(deferred).toEqual(direct);
      expect(deferred.name).toBe(name);
      expect(deferred.description).toBe(desc);
      expect(deferred.objectType).toBe(objType);
      expect(deferred.tag).toBe(tag);
    }
  });

  // #5675: FILE_NAME keeps $ and ($) author/organization lists undefined
  // (absent), distinct from literal () which decodes as [].
  it('parseSourceHeader keeps $ and ($) FILE_NAME author/organization absent vs literal ()', () => {
    const rng = createRng(BASE_SEED ^ 0x5675);
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const authMode = rng.pick(['unset', 'nullList', 'emptyList', 'named'] as const);
      const orgMode = rng.pick(['unset', 'nullList', 'emptyList', 'named'] as const);
      const authVal = `Auth_${rng.int(1, 999)}`;
      const orgVal = `Org_${rng.int(1, 999)}`;
      const encodeSlot = (mode: typeof authMode, val: string) =>
        mode === 'unset' ? '$' : mode === 'nullList' ? '($)' : mode === 'emptyList' ? '()' : `('${val}')`;

      const step = makeStep(
        'IFC4',
        "#1=IFCPROJECT('0000000000000000000000',$,'P',$,$,$,$,$,$);",
        `FILE_NAME('m.ifc','2026-01-01',${encodeSlot(authMode, authVal)},${encodeSlot(orgMode, orgVal)},'Pre','Sys','Auth');`,
      );
      const header = parseSourceHeader(new TextEncoder().encode(step));
      expect(header).toBeDefined();
      if (!header) continue;
      if (authMode === 'unset' || authMode === 'nullList') expect(header.author).toBeUndefined();
      else if (authMode === 'emptyList') expect(header.author).toEqual([]);
      else expect(header.author).toEqual([authVal]);

      if (orgMode === 'unset' || orgMode === 'nullList') expect(header.organization).toBeUndefined();
      else if (orgMode === 'emptyList') expect(header.organization).toEqual([]);
      else expect(header.organization).toEqual([orgVal]);
    }
  });

  // #11488: adding offsets must preserve inherited fields and member order.
  it('resolves mixed base and offset material layers and profiles', async () => {
    const rng = createRng(BASE_SEED ^ 0x11488);
    const parser = new IfcParser();
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const count = rng.int(2, 6);
      const offsetIndex = rng.int(0, count - 1);
      const rows = [
        "#5=IFCPROJECT('0000000000000000000005',$,'P',$,$,$,$,$,$);",
        "#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,.STANDARD.);",
        "#2=IFCBEAM('0000000000000000000002',$,'Beam',$,$,$,$,$,.BEAM.);",
        "#3=IFCRECTANGLEPROFILEDEF(.AREA.,'Section',$,0.1,0.2);",
      ];
      const members = Array.from({ length: count }, (_, j) => {
        const offset = j === offsetIndex;
        const suffix = offset ? 'WITHOFFSETS' : '';
        const materialName = 'Mat_' + rng.nextU32();
        const name = 'Member_' + j;
        const thickness = rng.int(1, 100) / 1024;
        const ref = '#' + (10 + j);
        rows.push(
          `${ref}=IFCMATERIAL('${materialName}',$,$);`,
          `#${20 + j}=IFCMATERIALLAYER${suffix}(${ref},${thickness},.F.,'${name}',$,$,$${offset ? ',.AXIS2.,(0.,0.01)' : ''});`,
          `#${30 + j}=IFCMATERIALPROFILE${suffix}('${name}',$,${ref},#3,$,$${offset ? ',(0.,0.01)' : ''});`,
        );
        return { name, materialName, thickness };
      });
      const refs = (start: number) => members.map((_, j) => '#' + (start + j)).join(',');
      rows.push(
        `#40=IFCMATERIALLAYERSET((${refs(20)}),'Layers',$);`,
        `#41=IFCMATERIALPROFILESET('Profiles',$,(${refs(30)}),$);`,
        "#42=IFCRELASSOCIATESMATERIAL('0000000000000000000042',$,$,$,(#1),#40);",
        "#43=IFCRELASSOCIATESMATERIAL('0000000000000000000043',$,$,$,(#2),#41);",
      );
      const store = await parser.parseColumnar(toBuffer(makeStep(rng.pick(['IFC4', 'IFC4X3']), rows.join('\n'))));
      const layers = extractMaterialsOnDemand(store, 1);
      const profiles = extractMaterialsOnDemand(store, 2);
      expect(layers?.layers?.map(({ name, materialName, thickness }) => ({ name, materialName, thickness }))).toEqual(members);
      expect(profiles?.profiles?.map(({ name, materialName }) => ({ name, materialName })))
        .toEqual(members.map(({ name, materialName }) => ({ name, materialName })));
      expect(layers?.unresolved || profiles?.unresolved).not.toBe(true);
    }
  });

  // #7213: IfcMaterialList entries with explicit STEP null ($) Name are
  // fully read unset names, not unresolved missing material data.
  it('IfcMaterialList with explicit STEP null ($) material names stays resolved', async () => {
    const rng = createRng(BASE_SEED ^ 0x7213);
    const parser = new IfcParser();
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const count = rng.int(1, 4);
      const matLines: string[] = [];
      const matIds: string[] = [];
      for (let m = 0; m < count; m++) {
        const mid = 20 + m;
        matIds.push(`#${mid}`);
        const nameExpr = m === 0 || rng.bool() ? '$' : `'Mat_${i}_${m}'`;
        matLines.push(`#${mid}=IFCMATERIAL(${nameExpr},$,'Cat_${m}');`);
      }
      const step = makeStep(
        'IFC4',
        [
          "#1=IFCPROJECT('0000000000000000000000',$,'P',$,$,$,$,$,$);",
          "#10=IFCWALL('0000000000000000000010',$,'W',$,$,$,$,$,.STANDARD.);",
          ...matLines,
          `#40=IFCMATERIALLIST((${matIds.join(',')}));`,
          "#41=IFCRELASSOCIATESMATERIAL('0000000000000000000041',$,'Rel',$,(#10),#40);",
        ].join('\n'),
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const mat = extractMaterialsOnDemand(store, 10);
      expect(mat).not.toBeNull();
      expect(mat?.unresolved).not.toBe(true);
      expect(mat?.materials?.length).toBe(count);
    }
  });

  // #3464: RelationshipExtractor reads IfcRelAssociatesMaterial with
  // RelatedObjects at slot 4 and RelatingMaterial at slot 5 (never swapped).
  it('RelationshipExtractor binds IfcRelAssociatesMaterial slots without dropping associations', () => {
    const rng = createRng(BASE_SEED ^ 0x3464);
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const targetCount = rng.int(1, 5);
      const targets = Array.from({ length: targetCount }, (_, k) => 100 + i * 10 + k);
      const materialId = 5000 + i;
      const relId = 9000 + i;
      const entity: IfcEntity = {
        expressId: relId,
        type: 'IFCRELASSOCIATESMATERIAL',
        attributes: ['0000000000000000000001', null, 'MatRel', null, targets, materialId],
      };
      const extractor = new RelationshipExtractor(new Map([[relId, entity]]));
      const rels = extractor.extractRelationships();
      expect(rels).toHaveLength(1);
      expect(rels[0]!.relatingObject).toBe(materialId);
      expect(rels[0]!.relatedObjects).toEqual(targets);
    }
  });

  // #3230: IFC_SUBTYPES includes furnishing subtypes so byType('IfcFurnishingElement')
  // finds IfcFurniture and IfcSystemFurnitureElement across generated IFC4 models.
  it('IFC_SUBTYPES maps furnishing and StandardCase families across parsed models', async () => {
    const rng = createRng(BASE_SEED ^ 0x3230);
    const parser = new IfcParser();
    const cases = process.env.IFC_PROPERTIES_DEEP === '1' ? 64 : 16;
    const furnishingTypes = ['IFCFURNITURE', 'IFCSYSTEMFURNITUREELEMENT'] as const;
    for (let i = 0; i < cases; i++) {
      const subtype = rng.pick(furnishingTypes);
      const step = makeStep(
        'IFC4',
        [
          "#1=IFCPROJECT('0000000000000000000000',$,'P',$,$,$,$,$,$);",
          `#10=${subtype}('0000000000000000000010',$,'Item_${i}',$,$,$,$,$,$);`,
        ].join('\n'),
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const parsedUpper = store.entities.getTypeName(10).toUpperCase();
      expect(parsedUpper).toBe(subtype);
      expect(IFC_SUBTYPES.IFCFURNISHINGELEMENT).toContain(parsedUpper);
      expect(IFC_SUBTYPES.IFCWALL).toContain('IFCWALLSTANDARDCASE');
      expect(IFC_SUBTYPES.IFCBEAM).toContain('IFCBEAMSTANDARDCASE');
    }
  });

  // #4909: cost read model keeps explicit empty IfcLabel ('') distinct from absent ($).
  it('cost asString preserves explicit empty string distinct from absent or non-string values', () => {
    const rng = createRng(BASE_SEED ^ 0x4909);
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const mode = rng.pick(['empty', 'null', 'undefined', 'number', 'text'] as const);
      if (mode === 'empty') {
        expect(asString('')).toBe('');
      } else if (mode === 'null') {
        expect(asString(null)).toBeUndefined();
      } else if (mode === 'undefined') {
        expect(asString(undefined)).toBeUndefined();
      } else if (mode === 'number') {
        expect(asString(rng.int(0, 999))).toBeUndefined();
      } else {
        const text = `Label_${rng.int(0, 9999)}`;
        expect(asString(text)).toBe(text);
      }
    }
  });

  // #4285: spatial hierarchy prefers the IfcProject-anchored parent over an
  // IfcRelAggregates back-edge cycle (even when the back-edge has a lower ID).
  it('spatial hierarchy prefers IfcProject-anchored parent over aggregation back-edge cycles', async () => {
    const rng = createRng(BASE_SEED ^ 0x4285);
    const parser = new IfcParser();
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const storeyCount = rng.int(1, 3);
      const cycleStoreyIdx = rng.int(0, storeyCount - 1);
      const storeyLines: string[] = [];
      const storeyRefs: string[] = [];
      for (let s = 0; s < storeyCount; s++) {
        const sid = 30 + s;
        storeyRefs.push(`#${sid}`);
        storeyLines.push(`#${sid}=IFCBUILDINGSTOREY('00000000000000000000${sid}',$,'Storey_${s}',$,$,$,$,$,.ELEMENT.,${s * 3}.);`);
      }
      const cycleStoreyId = 30 + cycleStoreyIdx;
      const step = makeStep(
        'IFC4',
        [
          "#10=IFCPROJECT('0000000000000000000010',$,'Proj',$,$,$,$,$,$);",
          "#20=IFCSITE('0000000000000000000020',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
          "#25=IFCBUILDING('0000000000000000000025',$,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);",
          ...storeyLines,
          // Deliberately put the cyclic back-edge (#cycleStorey -> #25) BEFORE legitimate edges.
          `#40=IFCRELAGGREGATES('0000000000000000000040',$,'BackEdge',$,#${cycleStoreyId},(#25));`,
          "#41=IFCRELAGGREGATES('0000000000000000000041',$,'ProjSite',$,#10,(#20));",
          "#42=IFCRELAGGREGATES('0000000000000000000042',$,'SiteBldg',$,#20,(#25));",
          `#43=IFCRELAGGREGATES('0000000000000000000043',$,'BldgStoreys',$,#25,(${storeyRefs.join(',')}));`,
        ].join('\n'),
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const root = store.spatialHierarchy?.project;
      expect(root?.expressId).toBe(10);
      const site = root?.children.find((c) => c.expressId === 20);
      expect(site).toBeDefined();
      const bldg = site?.children.find((c) => c.expressId === 25);
      expect(bldg).toBeDefined();
      expect(bldg?.children.map((c) => c.expressId).sort((a, b) => a - b)).toEqual(
        Array.from({ length: storeyCount }, (_, s) => 30 + s),
      );
    }
  });

  // #10383: the interior anchor of a notched face lies inside the face and
  // achieves near-maximal edge clearance (landing in the wide lobe, not the thin sill).
  it('shapeCentre places the anchor of notched U-faces in the wide open lobe', () => {
    const rng = createRng(BASE_SEED ^ 0x10383);
    const cases = process.env.IFC_PROPERTIES_DEEP === '1' ? 64 : 16;
    for (let i = 0; i < cases; i++) {
      // Asymmetric U-shaped notched face: wide left lobe [0..lobe] x [0..lobe],
      // deep central notch [lobe..lobe+notchW] x [sillH..lobe] (so vertex average
      // lies outside the face), and a thin right jamb of width 1 over a thin sill.
      // The widest horizontal scanline runs through the full-width sill (clearance <= sillH/2 <= 1),
      // whereas the wide left lobe has clearance lobe/2 >= 3.
      const lobe = rng.int(6, 10);
      const sillH = rng.int(1, 2);
      const notchW = lobe + rng.int(2, 6);
      const W = lobe + notchW + 1;
      const polygon: Vec3[] = [
        [0, 0, 0],
        [W, 0, 0],
        [W, lobe, 0],
        [W - 1, lobe, 0],
        [W - 1, sillH, 0],
        [lobe, sillH, 0],
        [lobe, lobe, 0],
        [0, lobe, 0],
      ];
      const face: ItemShape = { kind: 'face', polygon };
      const anchor = shapeCentre(face);
      expect(onShape(face, anchor)).toBe(true);
      const clearanceToLobe = Math.min(anchor[0], lobe - anchor[0], anchor[1], lobe - anchor[1]);
      expect(anchor[0]).toBeLessThan(lobe);
      expect(anchor[1]).toBeGreaterThan(sillH);
      expect(clearanceToLobe).toBeGreaterThanOrEqual(lobe * 0.42);
    }
  });

  // #9797: LazyMembership agrees with exact membership after warm-up and falls
  // back to undefined (binary search) without throwing if bitset allocation fails.
  it('LazyMembership matches exact set membership and falls back when bitset allocation fails', () => {
    const rng = createRng(BASE_SEED ^ 0x9797);
    const cases = process.env.IFC_PROPERTIES_DEEP === '1' ? 64 : 16;
    for (let i = 0; i < cases; i++) {
      const count = rng.int(8, 24);
      const idsList: number[] = [];
      let cur = rng.int(1, 5);
      for (let k = 0; k < count; k++) {
        idsList.push(cur);
        cur += rng.int(1, 4);
      }
      const ids = new Uint32Array(idsList);
      const present = new Set(idsList);
      const normal = new LazyMembership(ids);
      const oom = new LazyMembership(ids, () => {
        throw new RangeError('simulated OOM');
      });

      // Warm up past MEMBERSHIP_AFTER_LOOKUPS (256) so both paths trigger bitset build.
      for (let step = 0; step < 260; step++) {
        const probe = rng.int(0, cur + 5);
        const gotNormal = normal.has(probe);
        if (gotNormal !== undefined) expect(gotNormal).toBe(present.has(probe));
        expect(oom.has(probe)).toBeUndefined();
      }
      // After warm-up, normal answers exact booleans while failed allocation keeps falling back.
      for (const id of idsList) {
        expect(normal.has(id)).toBe(true);
        expect(oom.has(id)).toBeUndefined();
      }
      expect(normal.has(cur + 10)).toBe(false);
      expect(oom.has(cur + 10)).toBeUndefined();
    }
  });

  // #6427: on-demand-extractors retains its parsePropertyValue re-export.
  it('on-demand-extractors retains parsePropertyValue export', async () => {
    const mod: Record<string, unknown> = await import('./on-demand-extractors.js');
    expect(typeof mod.parsePropertyValue).toBe('function');
    const fn = mod.parsePropertyValue as (entity: IfcEntity) => { value: unknown; dataType: number };
    const rng = createRng(BASE_SEED ^ 0x6427);
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const label = `Beam-${rng.int(1, 9999)}`;
      const parsed = fn({
        expressId: 500 + i,
        type: 'IFCPROPERTYSINGLEVALUE',
        attributes: ['Ref', null, { typed: { type: 'IFCLABEL', value: label } }, null],
      });
      expect(parsed.value).toBe(label);
    }
  });
});
