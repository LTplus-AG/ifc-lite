/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { IfcParser, extractPropertiesOnDemand, validateStepInput } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { PropertyValueType } from '@ifc-lite/data';
import { parseIfcx, IFCLITE_ATTR, type IfcxFile } from '@ifc-lite/ifcx';
import { Ifc5Exporter } from './ifc5-exporter.js';
import * as exportApi from './index.js';
import { validateIfcxFile } from './__fixtures__/ifc5-official-schemas.js';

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

describe('IFC4 -> IFCX -> IFC4 lossless round-trip', () => {
  it('emits schema-valid IFCX with native IFC5 nodes + STEP provenance and reconstructs IFC4 losslessly', async () => {
    const store = await parseStepText(SAMPLE_IFC4);
    const view = new MutablePropertyView(null, 'test');
    view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    const ifcxResult = new Ifc5Exporter(store, null, view).export({ preserveStep: true, includeGeometry: false });
    const doc = JSON.parse(ifcxResult.content) as IfcxFile;

    // 1. Passes strict official + inline IFCX schema validation
    expect(validateIfcxFile(doc)).toEqual([]);
    expect(doc.data.some((n) => n.attributes?.[IFCX_STEP_HEADER])).toBe(true);

    // 2. Intermediate IFCX parses as a real IFC5 model via @ifc-lite/ifcx
    const ifcxBytes = new TextEncoder().encode(ifcxResult.content);
    const parsedIfcx = await parseIfcx(ifcxBytes.buffer.slice(ifcxBytes.byteOffset, ifcxBytes.byteOffset + ifcxBytes.byteLength));
    expect(parsedIfcx.entityCount).toBeGreaterThanOrEqual(5);

    // Wall node carries BOTH native IFC5 attributes AND typed STEP instance provenance
    const wallNode = doc.data.find((n) => n.path === '3DqaUydM99ehywE4_2hm1u');
    expect(wallNode?.attributes?.['bsi::ifc::class']).toEqual({
      code: 'IfcWall',
      uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/5/class/IfcWall',
    });
    expect(wallNode?.attributes?.['bsi::ifc::prop::IsExternal']).toBe(true);
    expect(wallNode?.attributes?.[IFCX_STEP_INSTANCE]).toMatchObject({ id: 17 });

    // 3. Reconstruct IFC4 STEP losslessly (no phantom edits on $ Name, '' Desc, or \X2\00C4\X0\)
    const stepResult = exportApi.exportIfcxToStep(ifcxBytes);
    expect(stepResult.targetSchema).toBe('IFC4');
    expect(stepResult.stats.reconciledEditCount).toBe(0);
    expect(stepResult.stats.deletedEntityCount).toBe(0);
    expect(stepResult.stats.entityCount).toBe(25);

    const reconstructedText = new TextDecoder().decode(stepResult.content);
    expect(reconstructedText).toBe(SAMPLE_IFC4);
    await expect(validateStepInput(stepResult.content, 'roundtrip.ifc')).resolves.toBeInstanceOf(Uint8Array);
  });

  it('reconciles native IFCX Name/Description edits, null removals, and tombstones back into STEP', async () => {
    const store = await parseStepText(SAMPLE_IFC4);
    const doc = JSON.parse(
      new Ifc5Exporter(store).export({ preserveStep: true, includeGeometry: false }).content,
    ) as IfcxFile;

    // Overlay edits: rename wall, add description, clear project description via null mask, delete sibling storey
    doc.data.push(
      {
        path: '3DqaUydM99ehywE4_2hm1u',
        attributes: {
          'bsi::ifc::prop::Name': 'Renamed Wall Ö',
          'bsi::ifc::prop::Description': 'Updated via IFCX',
        },
      },
      {
        path: '3k3rYVmQDDW90hT9pdtv9K',
        attributes: { 'bsi::ifc::prop::Description': null },
      },
      {
        path: '3k3rYVmQDDW90hT9mO86pt',
        attributes: { [IFCLITE_ATTR.DELETED]: true },
      },
    );

    const result = exportApi.exportIfcxToStep(doc, { timeStamp: '2026-12-06T18:30:00' });
    expect(result.stats.reconciledEditCount).toBe(3);
    expect(result.stats.deletedEntityCount).toBe(1);

    const out = new TextDecoder().decode(result.content);
    expect(out).toContain("FILE_NAME('sample.ifc','2026-12-06T18:30:00',");
    expect(out).toContain("#17=IFCWALL('3DqaUydM99ehywE4_2hm1u',#6,'Renamed Wall \\X2\\00D6\\X0\\','Updated via IFCX',$,#16,$,'W1',.STANDARD.);");
    expect(out).toContain("#11=IFCPROJECT('3k3rYVmQDDW90hT9pdtv9K',#6,'Main Project',$,$,$,$,(#10),#8);");
    expect(out).not.toContain('#25=IFCBUILDINGSTOREY');

    // Deleting a parent storey also cascades to its contained wall via IFCX subtree tombstones
    doc.data.push({ path: '3k3rYVmQDDW90hT9mO8S_F', attributes: { [IFCLITE_ATTR.DELETED]: true } });
    const cascaded = exportApi.exportIfcxToStep(doc, { timeStamp: '2026-12-06T18:30:00' });
    expect(cascaded.stats.deletedEntityCount).toBe(3);
    expect(new TextDecoder().decode(cascaded.content)).not.toContain('#17=IFCWALL');
  });

  it('preserves complex STEP records, duplicate GlobalIds, and raw Latin-1 bytes', async () => {
    const latin1Step = SAMPLE_IFC4
      .replace(
        "#19=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);",
        "#19=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60_\u00c4\u00df'),$);",
      )
      .replace(
        'ENDSEC;\nEND-ISO-10303-21;',
        "#26=(IFCLENGTHUNIT() IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.));\n"
        + "#27=IFCWALL('3DqaUydM99ehywE4_2hm1u',#6,'DupGuidWall',$,$,#16,$,'W2',.STANDARD.);\n"
        + 'ENDSEC;\nEND-ISO-10303-21;',
      );
    const rawBytes = Uint8Array.from(latin1Step, (c) => c.charCodeAt(0));
    const store = await new IfcParser().parseColumnar(rawBytes.buffer.slice(0));

    const ifcx = new Ifc5Exporter(store).export({ preserveStep: true, includeGeometry: false, onlyTreeEntities: false });
    const doc = JSON.parse(ifcx.content) as IfcxFile;
    expect(validateIfcxFile(doc)).toEqual([]);

    const headerNode = doc.data.find((n) => n.attributes?.[IFCX_STEP_HEADER]);
    expect((headerNode?.attributes?.[IFCX_STEP_HEADER] as { encoding?: string })?.encoding).toBe('latin1');

    const back = exportApi.exportIfcxToStep(ifcx.content);
    expect(back.stats.entityCount).toBe(27);
    expect(Buffer.compare(Buffer.from(back.content), Buffer.from(rawBytes))).toBe(0);
  });

  it('carries pending MutablePropertyView edits through IFC4 -> IFCX -> IFC4', async () => {
    const store = await parseStepText(SAMPLE_IFC4);
    const view = new MutablePropertyView(null, 'test');
    view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    view.setProperty(17, 'Pset_WallCommon', 'FireRating', 'REI90', PropertyValueType.Label);

    const ifcx = new Ifc5Exporter(store, null, view).export({ preserveStep: true, includeGeometry: false });
    const back = exportApi.exportIfcxToStep(ifcx.content);
    const out = new TextDecoder().decode(back.content);
    expect(out).toContain("#19=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI90'),$);");
  });

  it('enforces guards for visibleOnly, missing provenance, schema mismatch, and malformed chunks', async () => {
    const store = await parseStepText(SAMPLE_IFC4);
    expect(() => new Ifc5Exporter(store).export({ preserveStep: true, visibleOnly: true }))
      .toThrow(/visibleOnly/);

    const plainIfcx = new Ifc5Exporter(store).export({ includeGeometry: false });
    expect(JSON.parse(plainIfcx.content).data.some((n: { attributes?: Record<string, unknown> }) => n.attributes?.[IFCX_STEP_HEADER])).toBe(false);
    expect(() => exportApi.exportIfcxToStep(plainIfcx.content)).toThrow(/ifclite::step::header/);

    const preserved = new Ifc5Exporter(store).export({ preserveStep: true, includeGeometry: false });
    expect(() => exportApi.exportIfcxToStep(preserved.content, { schema: 'IFC2X3' })).toThrow(/IFC4 STEP provenance/);

    const badChunk = JSON.parse(preserved.content) as IfcxFile;
    badChunk.data.push({ path: 'bad-chunk', attributes: { [IFCX_STEP_RECORDS]: ['#999 INVALID'] } });
    expect(() => exportApi.exportIfcxToStep(badChunk)).toThrow(/expected '='/);
  });

  const fzkPath = resolve(__dirname, '../../../tests/models/ara3d/AC20-FZK-Haus.ifc');
  it.skipIf(!existsSync(fzkPath))('real fixture AC20-FZK-Haus.ifc passes official IFCX schema validation and restores cleanly', async () => {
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
