/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ordinary parsed elements kept ObjectType as '' in the entity table.
 * Every load path must now store the file's ObjectType, leave $ and derived *
 * as '', and leave IfcTypeObject rows '' because those classes have ElementType.
 */

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { IfcParser } from './ifc-parser.js';
import { scanAndBuildColumnarStore } from './columnar-store-builder.js';
import { fromTransport, toTransport } from './data-store-transport.js';
import { sourceBytesFromTransferable } from './source-bytes.js';
import { createDescriptionReader } from './columnar-description.js';
import { EntityExtractor } from './entity-extractor.js';
import { extractRootAttributesFromEntity } from './root-attribute-indices.js';

const STEP = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
#10=IFCWALL('0000000000000000000010',$,'Wall A',$,'Level',$,$,$,$);
#11=IFCWALL('0000000000000000000011',$,'Wall B',$,$,$,$,$,$);
#12=IFCWALL('0000000000000000000012',$,'Wall C',$,'',$,$,$,$);
#18=IFCPROJECT('0000000000000000000018',#5,'House',*,*,$,$,$,$);
#19=IFCPROJECT('0000000000000000000019',#5,'QuotedStar','*','*',$,$,$,$);
#20=IFCWALLTYPE('0000000000000000000020',$,'WT','Type desc','ShouldNotAppear',$,$,$,$,.STANDARD.);
#30=IFCBUILDINGSTOREY('0000000000000000000030',$,'L1',$,'Storey type',$,$,$,.ELEMENT.,0.);
#40=IFCANNOTATION('0000000000000000000040',$,'Note',$,'DIMENSION',$,$);
#50=IFCSYSTEM('0000000000000000000050',$,'Electrical',$,'ELEC');
#51=IFCSYSTEM('0000000000000000000051',$,'DerivedSys',*,*);
#60=IFCWALL('0000000000000000000060',$,'Esc1','O''Brien','Wand-\\X\\DCberzug-\\S\\D',$,$,$,$);
#61=IFCWALL('0000000000000000000061',$,'Esc2','O''Brien','Wand-\\X\\DCberzug-\\S\\D',$,$,$,$);
#62=IFCWALL('0000000000000000000062',$,'DerivedWall',*,*,$,$,$,$);
#63=IFCWALL('0000000000000000000063',$,'Commented',/* , */'Desc',/* , */'ObjType',$,$,$,$);
#64=IFCWALL('0000000000000000000064',/* , 'fake' */$,'Wall','Description','Level',$,$,$,$);
#65=IFCWALL('0000000000000000000065',/* note */#5,'Wall2','Desc2','Level2',$,$,$,$);
#66=IFCWALL('0000000000000000000066',$,'Wall3'/* , 'fake' */,'Desc3','Level3',$,$,$,$);
ENDSEC;END-ISO-10303-21;`;

function bytesOf(text = STEP): Uint8Array {
  return new TextEncoder().encode(text);
}

function bufferOf(text = STEP): ArrayBuffer {
  const bytes = bytesOf(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

async function parseMain(text = STEP) {
  return new IfcParser().parseColumnar(bufferOf(text), { disableWorkerScan: true });
}

function expectObjectTypes(store: { entities: { getName(id: number): string; getObjectType(id: number): string; getDescription(id: number): string } }) {
  expect(store.entities.getObjectType(10)).toBe('Level');
  expect(store.entities.getObjectType(11)).toBe('');
  expect(store.entities.getObjectType(12)).toBe('');
  expect(store.entities.getObjectType(18)).toBe('');
  expect(store.entities.getDescription(18)).toBe('');
  expect(store.entities.getObjectType(19)).toBe('*');
  expect(store.entities.getDescription(19)).toBe('*');
  expect(store.entities.getObjectType(20)).toBe('');
  expect(store.entities.getDescription(20)).toBe('Type desc');
  expect(store.entities.getObjectType(30)).toBe('Storey type');
  expect(store.entities.getObjectType(40)).toBe('DIMENSION');
  expect(store.entities.getObjectType(50)).toBe('ELEC');
  expect(store.entities.getObjectType(51)).toBe('');
  expect(store.entities.getDescription(51)).toBe('');
  expect(store.entities.getDescription(60)).toBe("O'Brien");
  expect(store.entities.getObjectType(60)).toBe('Wand-Überzug-Ä');
  expect(store.entities.getDescription(61)).toBe("O'Brien");
  expect(store.entities.getObjectType(61)).toBe('Wand-Überzug-Ä');
  expect(store.entities.getDescription(62)).toBe('');
  expect(store.entities.getObjectType(62)).toBe('');
  expect(store.entities.getDescription(63)).toBe('Desc');
  expect(store.entities.getObjectType(63)).toBe('ObjType');
  expect(store.entities.getName(64)).toBe('Wall');
  expect(store.entities.getDescription(64)).toBe('Description');
  expect(store.entities.getObjectType(64)).toBe('Level');
  expect(store.entities.getName(65)).toBe('Wall2');
  expect(store.entities.getDescription(65)).toBe('Desc2');
  expect(store.entities.getObjectType(65)).toBe('Level2');
  expect(store.entities.getName(66)).toBe('Wall3');
  expect(store.entities.getDescription(66)).toBe('Desc3');
  expect(store.entities.getObjectType(66)).toBe('Level3');
}

describe('entity table ObjectType', () => {
  it('reads ObjectType on the main-thread parse', async () => {
    expectObjectTypes(await parseMain());
  });

  it('reads ObjectType on the worker scan and build path', async () => {
    expectObjectTypes(await scanAndBuildColumnarStore(bufferOf(), {}));
  });

  it('reads ObjectType on a blocked source without materializing it', async () => {
    const raw = bytesOf();
    const source = sourceBytesFromTransferable({
      kind: 'blocked',
      blocks: raw.slice(),
      index: Uint32Array.of(0, raw.byteLength),
      storedMask: Uint8Array.of(1),
      blockSize: 65536,
      totalLength: raw.byteLength,
      contentKey: 'object-type',
    });
    expectObjectTypes(await new IfcParser().parseColumnar(source, { disableWorkerScan: true }));
  });

  it('keeps ObjectType across worker transport', async () => {
    const store = await parseMain();
    const { payload } = toTransport(store);
    expectObjectTypes(fromTransport(structuredClone(payload), bytesOf()));
  });

  it('treats unquoted STEP derived * as empty in extractRootAttributesFromEntity while preserving quoted *', () => {
    const derivedRec = new TextEncoder().encode("#18=IFCPROJECT('0000000000000000000018',#5,'House',*,*,$,$,$,$);");
    const quotedRec = new TextEncoder().encode("#19=IFCPROJECT('0000000000000000000019',#5,'House','*','*',$,$,$,$);");
    const derivedEntity = new EntityExtractor(derivedRec).extractEntity({
      expressId: 18, type: 'IFCPROJECT', byteOffset: 0, byteLength: derivedRec.byteLength, lineNumber: 1,
    });
    const quotedEntity = new EntityExtractor(quotedRec).extractEntity({
      expressId: 19, type: 'IFCPROJECT', byteOffset: 0, byteLength: quotedRec.byteLength, lineNumber: 1,
    });
    expect(derivedEntity).not.toBeNull();
    expect(quotedEntity).not.toBeNull();
    expect(extractRootAttributesFromEntity(derivedEntity!)).toEqual({
      globalId: '0000000000000000000018', name: 'House', description: '', objectType: '', tag: '',
    });
    expect(extractRootAttributesFromEntity(quotedEntity!)).toEqual({
      globalId: '0000000000000000000019', name: 'House', description: '*', objectType: '*', tag: '',
    });
  });

  it('reads plain ASCII Description without subarray views and leaves derived * empty', () => {
    const readDesc = createDescriptionReader('IFC4');
    const wall = new TextEncoder().encode("#10=IFCWALL('0000000000000000000010',$,'Wall A','Plain desc','Level',$,$,$,$);");
    const derived = new TextEncoder().encode("#18=IFCPROJECT('0000000000000000000018',#5,'House',*,*,$,$,$,$);");
    const views = vi.spyOn(wall, 'subarray');
    try {
      expect(readDesc('IFCWALL', wall, 0, wall.byteLength)).toBe('Plain desc');
      expect(views).not.toHaveBeenCalled();
    } finally {
      views.mockRestore();
    }
    expect(readDesc('IFCPROJECT', derived, 0, derived.byteLength)).toBe('');
  });
});

const fixtures: Array<{ rel: string; id: number; objectType: string }> = [
  { rel: 'various/revit-walls-3.ifc', id: 99, objectType: 'Level' },
];

for (const fixture of fixtures) {
  const path = new URL(`../../../tests/models/${fixture.rel}`, import.meta.url);
  it.skipIf(!existsSync(path))(`reads ObjectType from ${fixture.rel} #${fixture.id} (pnpm fixtures)`, async () => {
    const store = await new IfcParser().parseColumnar(
      new Uint8Array(readFileSync(path)).buffer,
      { disableWorkerScan: true },
    );
    expect(store.entities.getObjectType(fixture.id)).toBe(fixture.objectType);
  });
}
