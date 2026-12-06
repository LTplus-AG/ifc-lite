/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { IfcParser, extractPropertiesOnDemand, validateStepInput, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { PropertyValueType, StringTable, EntityTableBuilder, PropertyTableBuilder, QuantityTableBuilder, RelationshipGraphBuilder } from '@ifc-lite/data';
import { parseIfcx, IFCLITE_ATTR, type IfcxFile } from '@ifc-lite/ifcx';
import * as exportApi from './ifc5-exporter.js';
import { validateIfcxFile } from './__fixtures__/ifc5-official-schemas.js';
const { Ifc5Exporter } = exportApi;

const IFCX_STEP_HEADER = 'ifclite::step::header';
const IFCX_STEP_INSTANCE = 'ifclite::step::instance';
const IFCX_STEP_RECORDS = 'ifclite::step::records';

const SAMPLE_IFC4 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView_V1.0]'),'2;1');
FILE_NAME('sample.ifc','2024-03-10T12:00:00',('Alice'),('Org'),'ifc-lite','Author','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCORGANIZATION($,'Org',$,$,$);
#2=IFCAPPLICATION(#1,'1.0','Author','Author');
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCPERSON($,'Alice',$,$,$,$,$,$);
#5=IFCPERSONANDORGANIZATION(#4,#1,$);
#6=IFCOWNERHISTORY(#5,#2,$,.NOCHANGE.,$,$,$,1710072000);
#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#8=IFCUNITASSIGNMENT((#7));
#9=IFCAXIS2PLACEMENT3D(#3,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#9,$);
#11=IFCPROJECT('3k3rYVmQDDW90hT9pdtv9K',#6,'Main Project','Original Desc',$,$,$,(#10),#8);
#12=IFCLOCALPLACEMENT($,#9);
#13=IFCBUILDING('3k3rYVmQDDW90hT9pdtv9L',#6,$,$,$,#12,$,'Building Long',.ELEMENT.,$,$,$);
#14=IFCLOCALPLACEMENT(#12,#9);
#15=IFCBUILDINGSTOREY('3k3rYVmQDDW90hT9mO8S_F',#6,'Level 0',$,$,#14,$,$,.ELEMENT.,0.);
#16=IFCLOCALPLACEMENT(#14,#9);
#17=IFCWALL('3DqaUydM99ehywE4_2hm1u',#6,'Wall \\X2\\00C4\\X0\\1','',$,#16,$,'W1',.STANDARD.);
#18=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#19=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#20=IFCPROPERTYSET('3GyMrhoFW4z01N$8$28gdn',#6,'Pset_WallCommon',$,(#18,#19));
#21=IFCRELDEFINESBYPROPERTIES('2mQcscH4zO43fkth_BMjq4',#6,$,$,(#17),#20);
#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('18M1N3O8v0TvfnULSexYwc',#6,$,$,(#17),#15);
#23=IFCRELAGGREGATES('2Tp0Y1RCTYVG3kBW3f1hFa',#6,$,$,#11,(#13));
#24=IFCRELAGGREGATES('3QnmEzPqwebvbfIT3RQXck',#6,$,$,#13,(#15,#25));
#25=IFCBUILDINGSTOREY('3k3rYVmQDDW90hT9mO86pt',#6,'Level 1',$,$,#14,$,$,.ELEMENT.,3.);
ENDSEC;
END-ISO-10303-21;
`;

async function parseStepText(text: string) {
  const bytes = new TextEncoder().encode(text);
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new IfcParser().parseColumnar(buf);
}

function assertNoDanglingRefs(stepText: string): void {
  const defined = new Set<number>();
  const lines = stepText.split('\n').filter((l) => /^#\d+=/.test(l));
  for (const line of lines) defined.add(Number(/^#(\d+)=/.exec(line)![1]));
  for (const line of lines) {
    const body = line.slice(line.indexOf('=') + 1).replace(/'(?:''|[^'])*'/g, "''");
    for (const match of body.matchAll(/#(\d+)/g)) {
      expect(defined.has(Number(match[1])), `dangling ref #${match[1]} in ${line}`).toBe(true);
    }
  }
}

describe('IFC4 -> IFCX -> IFC4 lossless round-trip', () => {
  it('emits schema-valid IFCX with native IFC5 nodes + STEP provenance and reconstructs IFC4 losslessly', async () => {
    expect(typeof exportApi.exportIfcxToStep).toBe('function');
    const store = await parseStepText(SAMPLE_IFC4);
    const view = new MutablePropertyView(null, 'test');
    view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    const ifcxResult = new Ifc5Exporter(store, null, view).export({ preserveStep: true, includeGeometry: false });
    const doc = JSON.parse(ifcxResult.content) as IfcxFile;

    expect(validateIfcxFile(doc)).toEqual([]);
    expect(doc.data.some((n) => n.attributes?.[IFCX_STEP_HEADER])).toBe(true);

    const ifcxBytes = new TextEncoder().encode(ifcxResult.content);
    const parsedIfcx = await parseIfcx(ifcxBytes.buffer);
    expect(parsedIfcx.entityCount).toBeGreaterThanOrEqual(5);

    const wallNode = doc.data.find((n) => n.path === '3DqaUydM99ehywE4_2hm1u');
    expect(wallNode?.attributes?.['bsi::ifc::class']).toEqual({
      code: 'IfcWall',
      uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWall',
    });
    expect(wallNode?.attributes?.['bsi::ifc::prop::IsExternal']).toBe(true);
    expect(wallNode?.attributes?.[IFCX_STEP_INSTANCE]).toMatchObject({ id: 17 });

    const stepResult = exportApi.exportIfcxToStep(ifcxBytes);
    expect(stepResult.targetSchema).toBe('IFC4');
    expect(stepResult.stats.reconciledEditCount).toBe(0);
    expect(stepResult.stats.deletedEntityCount).toBe(0);
    expect(stepResult.stats.entityCount).toBe(25);
    expect(new TextDecoder().decode(stepResult.content)).toBe(SAMPLE_IFC4);
    await expect(validateStepInput(stepResult.content, 'roundtrip.ifc')).resolves.toBeInstanceOf(Uint8Array);
  });

  it('reconciles IFCX Name/Description edits, null removals, and tombstones without dangling STEP references', async () => {
    expect(typeof exportApi.exportIfcxToStep).toBe('function');
    const store = await parseStepText(SAMPLE_IFC4);
    const doc = JSON.parse(new Ifc5Exporter(store).export({ preserveStep: true, includeGeometry: false }).content) as IfcxFile;

    doc.data.push(
      { path: '3DqaUydM99ehywE4_2hm1u', attributes: { 'bsi::ifc::prop::Name': 'Renamed Wall Ö', 'bsi::ifc::prop::Description': 'Updated via IFCX' } },
      { path: '3k3rYVmQDDW90hT9pdtv9K', attributes: { 'bsi::ifc::prop::Description': null } },
      { path: '3k3rYVmQDDW90hT9mO86pt', attributes: { [IFCLITE_ATTR.DELETED]: true } },
    );

    const result = exportApi.exportIfcxToStep(doc, { timeStamp: '2026-12-06T18:30:00' });
    expect(result.stats.reconciledEditCount).toBe(3);
    expect(result.stats.deletedEntityCount).toBe(1);

    const out = new TextDecoder().decode(result.content);
    expect(out).toContain("FILE_NAME('sample.ifc','2026-12-06T18:30:00',");
    expect(out).toContain("#17=IFCWALL('3DqaUydM99ehywE4_2hm1u',#6,'Renamed Wall \\X2\\00D6\\X0\\','Updated via IFCX',$,#16,$,'W1',.STANDARD.);");
    expect(out).toContain("#11=IFCPROJECT('3k3rYVmQDDW90hT9pdtv9K',#6,'Main Project',$,$,$,$,(#10),#8);");
    expect(out).toContain("#24=IFCRELAGGREGATES('3QnmEzPqwebvbfIT3RQXck',#6,$,$,#13,(#15));");
    expect(out).not.toContain('#25=IFCBUILDINGSTOREY');
    assertNoDanglingRefs(out);

    // Deleting parent storey cascades to its contained wall and prunes all referencing IFCREL* lines cleanly
    doc.data.push({ path: '3k3rYVmQDDW90hT9mO8S_F', attributes: { [IFCLITE_ATTR.DELETED]: true } });
    const cascaded = exportApi.exportIfcxToStep(doc, { timeStamp: '2026-12-06T18:30:00' });
    expect(cascaded.stats.deletedEntityCount).toBe(3);
    const cascadedText = new TextDecoder().decode(cascaded.content);
    expect(cascadedText).not.toContain('#17=IFCWALL');
    expect(cascadedText).not.toContain('#21=IFCRELDEFINESBYPROPERTIES');
    expect(cascadedText).not.toContain('#22=IFCRELCONTAINEDINSPATIALSTRUCTURE');
    expect(cascadedText).not.toContain('#24=IFCRELAGGREGATES');
    assertNoDanglingRefs(cascadedText);
  });

  it('preserves complex records, duplicate GlobalIds, spaces/comments before semicolons, and BOM + Latin-1 bytes', async () => {
    expect(typeof exportApi.exportIfcxToStep).toBe('function');
    const spaced = SAMPLE_IFC4
      .replace('ISO-10303-21;', 'ISO-10303-21 /* magic */ ;')
      .replace('HEADER;', 'HEADER ;')
      .replace('ENDSEC;\nDATA;', 'ENDSEC /* h */ ;\nDATA /* d */ ;')
      .replace("#19=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);",
        "#19=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60_\u00c4\u00df'),$);")
      .replace('ENDSEC;\nEND-ISO-10303-21;',
        "#26=(IFCLENGTHUNIT() IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.));\n"
        + "#27=IFCWALL('3DqaUydM99ehywE4_2hm1u',#6,'DupGuidWall',$,$,#16,$,'W2',.STANDARD.);\n"
        + 'ENDSEC ;\nEND-ISO-10303-21 /* eof */ ;');
    const bodyBytes = Uint8Array.from(spaced, (c) => c.charCodeAt(0));
    const bomBytes = new Uint8Array(3 + bodyBytes.length);
    bomBytes.set([0xef, 0xbb, 0xbf], 0);
    bomBytes.set(bodyBytes, 3);
    const store = await new IfcParser().parseColumnar(bomBytes.buffer.slice(0));

    const ifcx = new Ifc5Exporter(store).export({ preserveStep: true, includeGeometry: false, onlyTreeEntities: false });
    const doc = JSON.parse(ifcx.content) as IfcxFile;
    expect(validateIfcxFile(doc)).toEqual([]);
    const headerNode = doc.data.find((n) => n.attributes?.[IFCX_STEP_HEADER]);
    expect((headerNode?.attributes?.[IFCX_STEP_HEADER] as { encoding?: string })?.encoding).toBe('latin1');

    // BOM-prefixed string input also parses cleanly
    const back = exportApi.exportIfcxToStep(`\uFEFF${ifcx.content}`);
    expect(back.stats.entityCount).toBe(27);
    expect(Buffer.from(back.content).includes(Buffer.from([0xc4, 0xdf]))).toBe(true);

    // Rejects >0xFF code points inside a latin1 payload instead of silently corrupting untouched bytes
    const badLatin1 = JSON.parse(ifcx.content) as IfcxFile;
    badLatin1.data.push({ path: 'bad-euro', attributes: { [IFCX_STEP_RECORDS]: ["#99=IFCLABEL('€');"] } });
    expect(() => exportApi.exportIfcxToStep(badLatin1)).toThrow(/latin1 STEP payload/);
  });

  it('carries pending MutablePropertyView edits and honors path-scoped header/chunk layer semantics', async () => {
    expect(typeof exportApi.exportIfcxToStep).toBe('function');
    const store = await parseStepText(SAMPLE_IFC4);
    const view = new MutablePropertyView(null, 'test');
    view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    view.setProperty(17, 'Pset_WallCommon', 'FireRating', 'REI90', PropertyValueType.Label);

    const doc = JSON.parse(new Ifc5Exporter(store, null, view).export({ preserveStep: true, includeGeometry: false }).content) as IfcxFile;
    // Unrelated node nulling ifclite::step::header must NOT wipe the real header node
    doc.data.push({ path: 'unrelated-node', attributes: { [IFCX_STEP_HEADER]: null } });
    // Layer-3 update on earlier header path beats layer-2 header on a second path
    const headerPath = doc.data.find((n) => n.attributes?.[IFCX_STEP_HEADER])!.path;
    const origHeader = doc.data.find((n) => n.path === headerPath)!.attributes![IFCX_STEP_HEADER] as { schemaVersion: string; statements: string[] };
    doc.data.push(
      { path: 'h2', attributes: { [IFCX_STEP_HEADER]: { schemaVersion: 'IFC4', statements: ["FILE_DESCRIPTION(('older'),'2;1');", "FILE_NAME('old','2020-01-01T00:00:00',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));"] } } },
      { path: headerPath, attributes: { [IFCX_STEP_HEADER]: origHeader } },
    );
    const back = exportApi.exportIfcxToStep(doc);
    expect(new TextDecoder().decode(back.content)).toContain("#19=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI90'),$);");
    expect(new TextDecoder().decode(back.content)).toContain("FILE_NAME('sample.ifc',");

    // Tombstoning both header paths removes provenance
    doc.data.push(
      { path: headerPath, attributes: { [IFCLITE_ATTR.DELETED]: true } },
      { path: 'h2', attributes: { [IFCLITE_ATTR.DELETED]: true } },
    );
    expect(() => exportApi.exportIfcxToStep(doc)).toThrow(/ifclite::step::header/);
  });

  it('enforces strict guards on sourceless stores, multi-DATA/trailing content, injection, duplicates, and malformed IFCX', async () => {
    expect(typeof exportApi.exportIfcxToStep).toBe('function');
    const store = await parseStepText(SAMPLE_IFC4);
    expect(() => new Ifc5Exporter(store).export({ preserveStep: true, visibleOnly: true })).toThrow(/visibleOnly/);

    const strings = new StringTable();
    const eb = new EntityTableBuilder(1, strings);
    eb.add(1, 'IFCWALL', 'g1', 'W', '', '');
    const sourceless = {
      fileSize: 0, schemaVersion: 'IFC4', entityCount: 1, parseTime: 0, source: new Uint8Array(0),
      entityIndex: { byId: new Map(), byType: new Map() }, strings, entities: eb.build(),
      properties: new PropertyTableBuilder(strings).build(), quantities: new QuantityTableBuilder(strings).build(),
      relationships: new RelationshipGraphBuilder().build(),
    } as unknown as IfcDataStore;
    expect(() => new Ifc5Exporter(sourceless).export({ preserveStep: true })).toThrow(/source bytes/);

    // Multi-DATA and trailing garbage fail closed
    const withTrailing = await parseStepText(`${SAMPLE_IFC4}TRAILING;`);
    expect(() => new Ifc5Exporter(withTrailing).export({ preserveStep: true })).toThrow(/after END-ISO-10303-21/);
    const withExtraSec = await parseStepText(SAMPLE_IFC4.replace('END-ISO-10303-21;', 'ANCHOR;\nENDSEC;\nEND-ISO-10303-21;'));
    expect(() => new Ifc5Exporter(withExtraSec).export({ preserveStep: true })).toThrow(/Unsupported STEP section/);

    const preserved = new Ifc5Exporter(store).export({ preserveStep: true, includeGeometry: false });
    expect(() => exportApi.exportIfcxToStep(preserved.content, { schema: 'IFC2X3' })).toThrow(/IFC4 STEP provenance/);

    // Statement injection in chunk, header, and instance
    const injectChunk = JSON.parse(preserved.content) as IfcxFile;
    injectChunk.data.push({ path: 'bad', attributes: { [IFCX_STEP_RECORDS]: ['#99=EVIL();ENDSEC;'] } });
    expect(() => exportApi.exportIfcxToStep(injectChunk)).toThrow(/Invalid preserved STEP entity body/);

    const injectHeader = JSON.parse(preserved.content) as IfcxFile;
    injectHeader.data.push({ path: 'h2', attributes: { [IFCX_STEP_HEADER]: { schemaVersion: 'IFC4', statements: ['ENDSEC;'] } } });
    expect(() => exportApi.exportIfcxToStep(injectHeader)).toThrow(/Invalid preserved STEP header statement/);

    const dupId = JSON.parse(preserved.content) as IfcxFile;
    dupId.data.push({ path: 'dup', attributes: { [IFCX_STEP_RECORDS]: ["#17=IFCWALL('a',#6,'X',$,$,#16,$,'W',.STANDARD.);"] } });
    expect(() => exportApi.exportIfcxToStep(dupId)).toThrow(/Duplicate STEP entity id #17/);
    const dupChunk = JSON.parse(preserved.content) as IfcxFile;
    dupChunk.data.push({ path: 'c1', attributes: { [IFCX_STEP_RECORDS]: ["#99=IFCGROUP('1234567890123456789012',#6,'G',$,$);"] } }, { path: 'c2', attributes: { [IFCX_STEP_RECORDS]: ["#99=IFCGROUP('1234567890123456789012',#6,'G',$,$);"] } });
    expect(() => exportApi.exportIfcxToStep(dupChunk)).toThrow(/Duplicate STEP entity id #99/);

    // Malformed IFCX structures, primitive/array attributes, non-string ifcxVersion, invalid schema version
    expect(() => exportApi.exportIfcxToStep('{"header":{"ifcxVersion":123},"data":[]}')).toThrow(/ifcxVersion/);
    expect(() => exportApi.exportIfcxToStep('{"header":{"ifcxVersion":"ifcx_alpha"},"data":[null]}')).toThrow(/data\[0\]/);
    expect(() => exportApi.exportIfcxToStep('{"header":{"ifcxVersion":"ifcx_alpha"},"data":[{"path":"a","attributes":123}]}')).toThrow(/attributes/);
    expect(() => exportApi.exportIfcxToStep('{"header":{"ifcxVersion":"ifcx_alpha"},"data":[{"path":"a","attributes":[]}]}')).toThrow(/attributes/);
    expect(() => exportApi.exportIfcxToStep(new Uint8Array([0xff, 0xfe]))).toThrow();
    const badSchema = JSON.parse(preserved.content) as IfcxFile;
    badSchema.data.push({ path: 'hs', attributes: { [IFCX_STEP_HEADER]: { schemaVersion: 'IFC4.39', statements: [] } } });
    expect(() => exportApi.exportIfcxToStep(badSchema)).toThrow(/Unsupported preserved STEP schema/);

    // Comment containing '=' and quote before '#' does not hide dangling-ref warning
    const warnDoc = JSON.parse(preserved.content) as IfcxFile;
    warnDoc.data.push(
      { path: '3k3rYVmQDDW90hT9mO86pt', attributes: { [IFCLITE_ATTR.DELETED]: true } },
      { path: 'extra-ref', attributes: { [IFCX_STEP_RECORDS]: ["/* 'a=b' */ #99=IFCGROUP('1234567890123456789012',#6,'G',$,$,#25);"] } },
    );
    const warned = exportApi.exportIfcxToStep(warnDoc);
    expect(warned.stats.warnings.some((w) => w.includes('#99') && w.includes('#25'))).toBe(true);
  });

  const fzkPath = resolve(__dirname, '../../../tests/models/ara3d/AC20-FZK-Haus.ifc');
  it.skipIf(!existsSync(fzkPath))('real fixture AC20-FZK-Haus.ifc passes official IFCX schema validation and restores cleanly', async () => {
    expect(typeof exportApi.exportIfcxToStep).toBe('function');
    const raw = readFileSync(fzkPath);
    const store = await new IfcParser().parseColumnar(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    const ifcx = new Ifc5Exporter(store).export({ preserveStep: true, includeGeometry: false, prettyPrint: false });
    const doc = JSON.parse(ifcx.content) as IfcxFile;
    expect(validateIfcxFile(doc)).toEqual([]);
    const restored = exportApi.exportIfcxToStep(ifcx.content);
    expect(restored.targetSchema).toBe('IFC4');
    expect(restored.stats.reconciledEditCount).toBe(0);
    await expect(validateStepInput(restored.content, 'AC20-FZK-Haus.ifc')).resolves.toBeInstanceOf(Uint8Array);
  });
});
