/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { isTypedMarker } from './attribute-real-slots.js';
import { exportAnonymizedSubset } from './anonymize-export.js';
import { isNonRootNameExempt } from './anonymize-scrub.js';
import {
  declaredNominalValueType,
  validatePropertyDataType,
} from './declared-property-type.js';
import { parseGLB } from './glb.js';
import { Ifc5AppearanceWriter } from './ifc5-appearance.js';
import { buildMaterialAttribute } from './ifc5-material.js';
import { exportToStep, StepExporter } from './step-exporter.js';
import { serializeStepValue } from './step-serialization.js';
import { countUsdMeshes } from './zero-content.js';

const DEFAULT_CASES = process.env.IFC_PROPERTIES_DEEP === '1' ? 256 : 24;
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

function makeStep(
  schema: 'IFC2X3' | 'IFC4' | 'IFC4X3',
  body: string,
  description = "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    description,
    "FILE_NAME('model.ifc','2026-01-01',('Author'),('Org'),'Pre','Sys','Auth');",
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

function buildGlb(jsonObj: unknown, binBytes: Uint8Array, extraTrailingBytes?: Uint8Array): Uint8Array {
  const enc = new TextEncoder();
  const rawJson = enc.encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (rawJson.length % 4)) % 4;
  const jsonChunkLen = rawJson.length + jsonPad;
  const binPad = (4 - (binBytes.length % 4)) % 4;
  const binChunkLen = binBytes.length + binPad;
  const declaredTotalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;
  const fullLen = declaredTotalLen + (extraTrailingBytes?.length ?? 0);
  const out = new Uint8Array(fullLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, declaredTotalLen, true);
  let off = 12;
  dv.setUint32(off, jsonChunkLen, true);
  dv.setUint32(off + 4, 0x4e4f534a, true);
  off += 8;
  out.set(rawJson, off);
  out.fill(0x20, off + rawJson.length, off + jsonChunkLen);
  off += jsonChunkLen;
  dv.setUint32(off, binChunkLen, true);
  dv.setUint32(off + 4, 0x004e4942, true);
  off += 8;
  out.set(binBytes, off);
  off += binChunkLen;
  if (extraTrailingBytes) {
    out.set(extraTrailingBytes, off);
  }
  return out;
}

describe('historical regression properties (@ifc-lite/export — STEP, edits, anonymize, GLB, IFC5)', () => {
  // #3600: exportToStep defaults to the source model's schema, not hardcoded IFC4.
  it('exportToStep defaults to the source model schema across IFC2X3, IFC4, and IFC4X3', async () => {
    const rng = createRng(BASE_SEED ^ 0x3600);
    const parser = new IfcParser();
    const schemas = ['IFC2X3', 'IFC4', 'IFC4X3'] as const;
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const schema = schemas[i % schemas.length]!;
      const wallName = `Wall_${rng.int(1, 9999)}`;
      const wallLine = schema === 'IFC2X3'
        ? `#10=IFCWALL('0000000000000000000010',$,'${wallName}',$,$,$,$,$);`
        : `#10=IFCWALL('0000000000000000000010',$,'${wallName}',$,$,$,$,$,.STANDARD.);`;
      const step = makeStep(
        schema,
        `#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);\n${wallLine}`,
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const exported = exportToStep(store);
      expect(exported).toContain(`FILE_SCHEMA(('${schema}'))`);
    }
  });

  // #12681: editing a quantity in an IfcElementQuantity preserves the source
  // quantity set GlobalId and its IfcRelDefinesByProperties GlobalId while
  // writing the edited quantity payload.
  it('editing a quantity set preserves both set and relationship GlobalIds', async () => {
    const rng = createRng(BASE_SEED ^ 0x12681);
    const parser = new IfcParser();
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const qsetGuid = `1QsetGuid000000000${String(1000 + i)}`;
      const relGuid = `2RelGuid0000000000${String(1000 + i)}`;
      const rawTenths = rng.int(10, 200);
      const newLen = (rawTenths === 35 ? 36 : rawTenths) / 10;
      const step = makeStep(
        'IFC4',
        [
          "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
          "#10=IFCWALL('0000000000000000000010',$,'Wall',$,$,$,$,$,.STANDARD.);",
          "#20=IFCQUANTITYLENGTH('Length',$,$,3.5,$);",
          `#21=IFCELEMENTQUANTITY('${qsetGuid}',$,'Qto_WallBaseQuantities',$,'Base',(#20));`,
          `#22=IFCRELDEFINESBYPROPERTIES('${relGuid}',$,$,$,(#10),#21);`,
        ].join('\n'),
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const view = new MutablePropertyView(store.properties, 'm1');
      view.setQuantity(10, 'Qto_WallBaseQuantities', 'Length', newLen, QuantityType.Length);
      const exporter = new StepExporter(store, view);
      const out = new TextDecoder().decode(exporter.export({ schema: 'IFC4', applyMutations: true }).content);
      const qsetMatch = new RegExp(`#(\\d+)=IFCELEMENTQUANTITY\\('${qsetGuid}',[^;]*\\(#(\\d+)\\)\\);`).exec(out);
      expect(qsetMatch).not.toBeNull();
      const qsetId = qsetMatch![1]!;
      const qtyId = qsetMatch![2]!;
      expect(out).toMatch(new RegExp(`IFCRELDEFINESBYPROPERTIES\\('${relGuid}',[^;]*\\(#10\\),#${qsetId}\\);`));
      const qtyMatch = new RegExp(`#${qtyId}=IFCQUANTITYLENGTH\\('Length',\\$,\\$,([0-9.]+),\\$\\);`).exec(out);
      expect(qtyMatch).not.toBeNull();
      expect(Number(qtyMatch![1])).toBeCloseTo(newLen, 6);
    }
  });

  // #3724, #3270: declaredNominalValueType honours explicit named string members
  // within one EXPRESS base and relaxes out-of-domain IfcPHMeasure/IfcHeatingValueMeasure.
  it('enforces EXPRESS base declarations and constrained IfcValue WHERE rules', () => {
    const rng = createRng(BASE_SEED ^ 0x3270);
    const namedPairs: Array<[PropertyValueType, string]> = [
      [PropertyValueType.Label, 'IfcLabel'],
      [PropertyValueType.Identifier, 'IfcIdentifier'],
      [PropertyValueType.Text, 'IfcText'],
    ];
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const [valType, expectedName] = rng.pick(namedPairs);
      const otherSource = rng.pick(['IfcLabel', 'IfcIdentifier', 'IfcText']);
      const str = `Code-${rng.int(1, 999)}`;
      expect(declaredNominalValueType(str, valType, otherSource)).toBe(expectedName);

      // Constrained IfcPHMeasure: valid in [0, 14], invalid outside [0, 14] -> null (relaxes to IFCREAL).
      const validPh = rng.int(0, 140) / 10;
      expect(declaredNominalValueType(validPh, PropertyValueType.Real, 'IfcPHMeasure')).toBe('IfcPHMeasure');
      expect(validatePropertyDataType(validPh, 'IfcPHMeasure').dataType).toBe('IfcPHMeasure');

      const badPh = rng.bool() ? -(rng.int(1, 50) / 10) : 14 + rng.int(1, 50) / 10;
      expect(declaredNominalValueType(badPh, PropertyValueType.Real, 'IfcPHMeasure')).toBeNull();
      expect(() => validatePropertyDataType(badPh, 'IfcPHMeasure')).toThrow(/violates the domain of IfcPHMeasure/i);

      // Constrained IfcHeatingValueMeasure: strictly > 0, invalid <= 0 -> null (relaxes to IFCREAL).
      const validHeat = rng.int(1, 500) / 10;
      expect(declaredNominalValueType(validHeat, PropertyValueType.Real, 'IfcHeatingValueMeasure')).toBe('IfcHeatingValueMeasure');
      const badHeat = -(rng.int(0, 50) / 10);
      expect(declaredNominalValueType(badHeat, PropertyValueType.Real, 'IfcHeatingValueMeasure')).toBeNull();
      expect(() => validatePropertyDataType(badHeat, 'IfcHeatingValueMeasure')).toThrow(/violates the domain of IfcHeatingValueMeasure/i);
    }
  });

  // #3647, #4049: exportAnonymizedSubset blanks FILE_DESCRIPTION instead of
  // carrying identifying header text verbatim, while exempting IfcComplexProperty.Name.
  it('exportAnonymizedSubset blanks FILE_DESCRIPTION and preserves IfcComplexProperty names', async () => {
    const rng = createRng(BASE_SEED ^ 0x3647);
    const parser = new IfcParser();
    expect(isNonRootNameExempt('IFCCOMPLEXPROPERTY')).toBe(true);
    const cases = process.env.IFC_PROPERTIES_DEEP === '1' ? 64 : 16;
    for (let i = 0; i < cases; i++) {
      const secretMarker = `SecretClientProject_${rng.int(1000, 9999)}`;
      const complexName = `ComplexGroup_${rng.int(1, 99)}`;
      const step = makeStep(
        'IFC4',
        [
          "#1=IFCPROJECT('0000000000000000000001',$,'SecretProject',$,$,$,$,$,$);",
          "#10=IFCWALL('0000000000000000000010',$,'SecretWall',$,$,$,$,$,.STANDARD.);",
          "#20=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('2HR'),$);",
          `#21=IFCCOMPLEXPROPERTY('${complexName}',$,'Usage',(#20));`,
          "#22=IFCPROPERTYSET('0000000000000000000022',$,'Pset_WallCommon',$,(#21));",
          "#23=IFCRELDEFINESBYPROPERTIES('0000000000000000000023',$,$,$,(#10),#22);",
        ].join('\n'),
        `FILE_DESCRIPTION(('Comment [${secretMarker}]'),'2;1');`,
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const res = exportAnonymizedSubset(store, new Set([10, 20, 21, 22, 23]), { keepPropertySets: true });
      const text = new TextDecoder().decode(res.content);
      expect(text).not.toContain(secretMarker);
      expect(text).toContain(`IFCCOMPLEXPROPERTY('${complexName}'`);
    }
  });

  // #10414: literal STEP markers are recognized by isTypedMarker and serialized
  // as quoted STEP string literals even when their text looks like a ref (#12) or enum (.FOO.).
  it('preserves literal STEP markers through isTypedMarker and serializeStepValue', () => {
    const rng = createRng(BASE_SEED ^ 0x10414);
    const tricky = [
      (n: number) => `#${n}`,
      (n: number) => `.ENUM_${n}.`,
      (n: number) => `LiteralLabel_${n}`,
    ];
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const text = rng.pick(tricky)(rng.int(1, 9999));
      const marker = { literal: text };
      expect(isTypedMarker(marker)).toBe(true);
      expect(serializeStepValue(marker)).toBe(`'${text}'`);
    }
  });

  // #11264: StepExporter refuses unplanned map conversions without a ProjectedCRS.
  it('refuses map conversion mutations when no ProjectedCRS exists or is supplied', async () => {
    const rng = createRng(BASE_SEED ^ 0x11264);
    const parser = new IfcParser();
    const cases = process.env.IFC_PROPERTIES_DEEP === '1' ? 64 : 16;
    for (let i = 0; i < cases; i++) {
      const step = makeStep(
        'IFC4',
        [
          "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,(#2),$);",
          "#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);",
          '#3=IFCAXIS2PLACEMENT3D(#4,$,$);',
          '#4=IFCCARTESIANPOINT((0.,0.,0.));',
        ].join('\n'),
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const exporter = new StepExporter(store);
      expect(() =>
        exporter.export({
          schema: 'IFC4',
          georefMutations: {
            mapConversion: {
              eastings: rng.int(1000, 900000),
              northings: rng.int(1000, 900000),
              orthogonalHeight: rng.int(0, 500),
            },
          },
        }),
      ).toThrow(/IfcProjectedCRS|CRS/i);
    }
  });

  // #3509: parseGLB bounds chunk traversal by declared header totalLen and
  // throws on chunks whose length extends past totalLen.
  it('parseGLB ignores trailing bytes past declared totalLen and rejects overrunning chunks', () => {
    const rng = createRng(BASE_SEED ^ 0x3509);
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const realTag = `mesh-${rng.int(1, 9999)}`;
      const realBin = new Uint8Array([rng.int(1, 250), rng.int(1, 250), rng.int(1, 250), rng.int(1, 250)]);

      // Construct an adversarial phantom JSON chunk appended AFTER declared totalLen.
      const fakeJson = new TextEncoder().encode('{"asset":{"version":"2.0","generator":"EVIL"}}  ');
      const fakeChunk = new Uint8Array(8 + fakeJson.length);
      const fdv = new DataView(fakeChunk.buffer);
      fdv.setUint32(0, fakeJson.length, true);
      fdv.setUint32(4, 0x4e4f534a, true);
      fakeChunk.set(fakeJson, 8);

      const glbWithTrailing = buildGlb({ asset: { version: '2.0', generator: realTag } }, realBin, fakeChunk);
      const parsed = parseGLB(glbWithTrailing);
      expect(parsed.json.asset.generator).toBe(realTag);
      expect(Array.from(parsed.bin!.subarray(0, 4))).toEqual(Array.from(realBin));

      // Overrunning chunk length beyond totalLen must throw.
      const corrupt = buildGlb({ asset: { version: '2.0' } }, realBin);
      const cdv = new DataView(corrupt.buffer);
      cdv.setUint32(12, corrupt.byteLength + 16, true);
      expect(() => parseGLB(corrupt)).toThrow(/extends beyond declared length/i);
    }
  });

  // #3676, 9db1a2b7cb: IFC5 material attribute carries the required uri key, and
  // Ifc5AppearanceWriter emits slash-free fragment paths compatible with layered composition.
  it('IFC5 material carries required uri key and appearance fragment paths avoid slashes', async () => {
    const rng = createRng(BASE_SEED ^ 0x3676);
    const parser = new IfcParser();
    const cases = process.env.IFC_PROPERTIES_DEEP === '1' ? 64 : 16;
    for (let i = 0; i < cases; i++) {
      const matName = `Steel_${rng.int(1, 999)}`;
      const step = makeStep(
        'IFC4',
        [
          "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);",
          "#10=IFCWALL('0000000000000000000010',$,'Wall',$,$,$,$,$,.STANDARD.);",
          `#20=IFCMATERIAL('${matName}',$,$);`,
          "#21=IFCRELASSOCIATESMATERIAL('0000000000000000000021',$,$,$,(#10),#20);",
        ].join('\n'),
      );
      const store = await parser.parseColumnar(toBuffer(step));
      const attr = buildMaterialAttribute(store, 10);
      expect(attr).toBeDefined();
      expect(attr?.code).toBe(matName);
      expect(typeof attr?.uri).toBe('string');

      const writer = new Ifc5AppearanceWriter(new Set(['root-wall']));
      const owner = { path: 'root-wall', attributes: {} };
      const meshCount = rng.int(1, 3);
      const meshes = Array.from({ length: meshCount }, (_, k) => ({
        expressId: 10,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        color: [0.2 * (k + 1), 0.3, 0.4, 1.0] as [number, number, number, number],
      }));
      const fragments = writer.fragments(owner, meshes, () => ({
        points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
        faceVertexIndices: [0, 1, 2],
      }));
      expect(fragments).toHaveLength(meshCount);
      for (const frag of fragments) {
        expect(frag.path.includes('/')).toBe(false);
      }
    }
  });

  // #7760: countUsdMeshes accurately counts rendered Mesh prims and returns 0 for empty USD.
  it('countUsdMeshes reports exact mesh counts and 0 for empty USD headers', () => {
    const rng = createRng(BASE_SEED ^ 0x7760);
    const enc = new TextEncoder();
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const n = rng.int(0, 6);
      const body = Array.from({ length: n }, (_, k) => `    def Mesh "M_${k}" {\n    }`).join('\n');
      const usda = `#usda 1.0\ndef Xform "World" {\n${body}\n}\n`;
      expect(countUsdMeshes(enc.encode(usda))).toBe(n);
    }
  });
});
