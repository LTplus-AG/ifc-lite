/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { IfcParser, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { ATTR, IFCLITE_ATTR, composeIfcx, type IfcxFile } from '@ifc-lite/ifcx';
import { Ifc5Exporter, exportIfcxToStep } from './ifc5-exporter.js';
import { tryRestoreIfcxFromStep } from './ifc5-ifcx-restore.js';

const TRI = { points: [[0, 0, 0], [4.125, 0, 0], [4.125, 0, 3], [0, 0, 3]], faceVertexIndices: [0, 1, 2, 0, 2, 3] };

describe('exportIfcxToStep and the limits of ifcx-param', () => {
  const twice = (row: string) => '{"header":{"ifcxVersion":"ifcx_alpha"},"data":['
    + `{"path":"b","path":"a","attributes":{"bsi::ifc::class":{"code":"IfcProject"},"${row}":"A"}}]}`;
  const inputs = (text: string) => [text, `\ufeff${text}`, new TextEncoder().encode(text)];

  it('apply to a file with its data', () => {
    for (const row of ['ifcxparam::row', '\\u0069fcxparam::row']) {
      for (const input of inputs(twice(row))) expect(() => exportIfcxToStep(input)).toThrow(/^Invalid IFCX input: .*\(duplicateMember\)$/);
    }
  });

  it('rejects a raw byte order mark before checking duplicate members (ifcx-param#34)', () => {
    const bytes = new TextEncoder().encode(`\ufeff${twice('ifcxparam::row')}`);
    expect(() => exportIfcxToStep(bytes)).toThrow(/\(fileEncoding\)$/);
  });

  it('leave another file as it was', () => {
    for (const input of inputs(twice('acme::row'))) expect(exportIfcxToStep(input).stats.entityCount).toBeGreaterThan(0);
  });
});

async function parseStep(bytes: Uint8Array) {
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, { disableWorkerScan: true });
}

function makeNativeIfcx(): IfcxFile & { customMeta: string } {
  const longName = `W${'a'.repeat(270)}`;
  const longProp = `Prop${'x'.repeat(260)}`;
  return {
    header: { id: 'native-ifcx-test', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'test-author', timestamp: '+099999-01-01T00:00:00Z' },
    imports: [{ uri: 'https://ifcx.dev/@standards.buildingsmart.org/ifc/core/ifc@v5a.ifcx' }],
    schemas: { 'acme::custom::note': { value: { dataType: 'String' } } },
    customMeta: 'kept-top-level',
    data: [
      {
        path: 'proj-root', children: { site: '__ifclite_orphan_meshes__', proto: 'style-proto', del: 'deleted-mesh' },
        attributes: {
          [ATTR.CLASS]: { code: 'IfcProject', uri: 'u' }, 'bsi::ifc::prop::Name': 'Native Project', 'bsi::ifc::prop::Description': 'Root',
          'ifclite::georeference::v1': { IfcProjectedCRS: { Name: 'EPSG:2056' }, IfcMapConversion: { Eastings: 2600000.5, Northings: 1200000.25, OrthogonalHeight: 420.1, XAxisAbscissa: 1, XAxisOrdinate: 0, Scale: 1 } },
        },
      },
      { path: 'style-proto', attributes: { [ATTR.DIFFUSE_COLOR]: [0.8, 0.2, 0.1], [ATTR.OPACITY]: 0.75 } },
      { path: 'deleted-mesh', attributes: { [IFCLITE_ATTR.DELETED]: true, [ATTR.MESH]: { points: [[8, 8, 8], [9, 8, 8], [8, 9, 8]], faceVertexIndices: [0, 1, 2] } } },
      // Real IfcSite whose path equals the old orphan-mesh sentinel + spatial/virtual material guard
      { path: '__ifclite_orphan_meshes__', children: { space: 'space-1', virt: 'virt-1', wall: 'wall-1', open: 'open-1', quad: 'quad-node' }, attributes: { [ATTR.CLASS]: { code: 'IfcSite', uri: 'u' }, 'bsi::ifc::prop::Name': 'MySite' } },
      { path: 'space-1', attributes: { [ATTR.CLASS]: { code: 'IfcSpace', uri: 'u' }, 'bsi::ifc::prop::Name': 'Room', [ATTR.MATERIAL]: { code: 'Air', uri: 'u' } } },
      { path: 'virt-1', attributes: { [ATTR.CLASS]: { code: 'IfcVirtualElement', uri: 'u' }, 'bsi::ifc::prop::Name': 'Virt', [ATTR.MATERIAL]: { code: 'Ghost', uri: 'u' }, [ATTR.TRANSFORM]: { transform: [[1e160, 0, 0, 0], [0, 1e160, 0, 0], [0, 0, 1e160, 0], [0, 0, 0, 1]] } } },
      {
        path: 'wall-1', inherits: { style: 'style-proto' }, children: { shiftedMesh: 'shifted-child' }, extraField: 'kept-node-field',
        attributes: {
          [ATTR.CLASS]: { code: 'IfcWallStandardCase', uri: 'u' }, 'bsi::ifc::prop::Name': longName, 'bsi::ifc::prop::Description': 'Exterior',
          'bsi::ifc::v5a::Pset_WallCommon::IsExternal': true,
          [`bsi::ifc::v5a::Pset_WallCommon::${longProp}A`]: 42, [`bsi::ifc::v5a::Pset_WallCommon::${longProp}B`]: 99,
          'bsi::ifc::prop::BadIntFloat': { type: 'IfcInteger', value: 3.14 }, 'bsi::ifc::prop::BadIntHuge': { type: 'IfcInteger', value: 1e25 },
          [ATTR.MATERIAL]: { code: 'Concrete', uri: 'u' },
          [ATTR.TRANSFORM]: { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [10.5, -2.25, 0, 1]] },
          [ATTR.MESH]: { points: [[9, 9, 9], [10, 9, 9], [9, 10, 9]], faceVertexIndices: [0, 1, 2] }, 'acme::custom::note': 'layer-1',
        },
      } as IfcxFile['data'][number],
      { path: 'wall-1', attributes: { [ATTR.MESH]: TRI, 'acme::custom::note': null } },
      { path: 'shifted-child', attributes: { [ATTR.TRANSFORM]: { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [10, 0, 0, 1]] }, [ATTR.MESH]: { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } },
      { path: 'scaled-wall', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' }, [ATTR.TRANSFORM]: { transform: [[2, 0, 0, 0], [0, 2, 0, 0], [0, 0, 2, 0], [1, 2, 3, 1]] }, [ATTR.MESH]: { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] } } },
      { path: 'inst-proto', attributes: { [ATTR.MESH]: { points: [[0, 0, 0], [1, 0, 0], [0, 0, 1]], faceVertexIndices: [0, 1, 2] } } },
      { path: 'inst-shifted', inherits: { m: 'inst-proto' }, attributes: { [ATTR.TRANSFORM]: { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [7, 0, 0, 1]] } } },
      { path: 'open-1', attributes: { [ATTR.CLASS]: { code: 'IfcOpeningElement', uri: 'u' }, [ATTR.MESH]: { $stepMeshRef: 999 } } },
      { path: 'quad-node', attributes: { [ATTR.CLASS]: { code: 'IfcBridgePart', uri: 'u' }, [ATTR.MESH]: { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2, 3], faceVertexCounts: [4] } } },
    ],
  };
}

describe('Native IFCX -> IFC4 -> IFCX lossless round-trip', () => {
  it('emits valid IFC4 entities/meshes/psets/materials and restores exact IFCX without duplicating mesh floats', async () => {
    const doc = makeNativeIfcx();
    const step = exportIfcxToStep(doc, { timeStamp: '2026-06-01T12:00:00Z' });
    expect(step).toMatchObject({ sourceSchema: 'IFC5', targetSchema: 'IFC4' });
    const text = new TextDecoder().decode(step.content);

    expect(text).toContain("FILE_SCHEMA(('IFC4'));");
    expect(text).toContain("FILE_NAME('model.ifc','2026-06-01T12:00:00'");
    expect(text).toContain('IFCPROJECT('); expect(text).toContain('IFCWALL(');
    expect(text).toContain('IFCMAPCONVERSION('); expect(text).toContain('IFCSTYLEDITEM(');
    expect(text).toContain("'Pset_WallCommon'");
    // Both >255-char properties survive; translated child, 2x-scaled wall, and classless inherited instance emit exact composed STEP geometry
    expect(text).toContain('IFCINTEGER(42)'); expect(text).toContain('IFCINTEGER(99)');
    expect(text).toContain("'shifted-child'"); expect(text).toContain('IFCCARTESIANPOINT((10.5,-2.25,0.))'); expect(text).toContain('IFCCARTESIANPOINT((20.5,-2.25,0.))');
    expect(text).toContain('IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2.,0.,0.),(0.,2.,0.)))'); expect(text).toContain('IFCCARTESIANPOINT((1.,2.,3.))');
    expect(text).toContain("'inst-shifted'"); expect(text).toContain('IFCCARTESIANPOINT((7.,0.,0.))'); expect(text).not.toContain("'inst-proto'");
    expect(text).toContain("IFCMATERIAL('Concrete',$,$);");
    expect(text).not.toContain("IFCMATERIAL('Air'"); expect(text).not.toContain("IFCMATERIAL('Ghost'");
    expect(text).not.toContain('IFCINTEGER(3.14)'); expect(text).not.toContain('IFCINTEGER(1e+25)');
    expect(text).toContain('IFCREAL(3.14)'); expect(text).not.toContain("'IfcXMeshGeometry'"); expect(text).not.toContain('IFCOPENINGELEMENT(');
    const psetIdx = text.indexOf('IfcxChunk_0');
    expect(psetIdx).toBeGreaterThan(0);
    expect(text.slice(0, psetIdx)).toContain('4.125'); expect(text.slice(psetIdx)).not.toContain('4.125');

    const store = await parseStep(step.content);
    const restored = new Ifc5Exporter(store).export({ preserveStep: true });
    const after = JSON.parse(restored.content) as IfcxFile & { customMeta?: string };
    expect(after).toEqual(doc);
    expect(restored.stats.meshCount).toBe(3);
    expect(composeIfcx(after).get('open-1')?.attributes.get(ATTR.MESH)).toEqual({ $stepMeshRef: 999 });
    // Filtering flags (includeGeometry/includeProperties/visibleOnly) & external STEP edits never return stale restored IFCX
    const noGeom = new Ifc5Exporter(store).export({ preserveStep: true, includeGeometry: false });
    expect(noGeom.stats.meshCount).toBe(0); expect((JSON.parse(noGeom.content) as IfcxFile).data.some((n) => n.attributes && ATTR.MESH in n.attributes)).toBe(false);
    const noProps = JSON.parse(new Ifc5Exporter(store).export({ preserveStep: true, includeProperties: false }).content) as IfcxFile;
    expect(noProps.data.some((n) => Object.keys(n.attributes ?? {}).some((k) => k.includes('IsExternal')))).toBe(false);
    const wallExpressId = Array.from({ length: store.entities.count }, (_, i) => store.entities.expressId[i]).find((id) => store.entities.getName(id).startsWith('Waaa'))!;
    expect(() => new Ifc5Exporter(store).export({ preserveStep: true, visibleOnly: true, hiddenEntityIds: new Set([wallExpressId]) })).toThrow(/visibleOnly/);
    const extEdited = text.replace("IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);", "IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.F.),$);");
    expect(extEdited).not.toEqual(text);
    const extRestored = composeIfcx(JSON.parse(new Ifc5Exporter(await parseStep(new TextEncoder().encode(extEdited))).export({ preserveStep: true }).content) as IfcxFile);
    expect([...extRestored.values()].some((n) => n.attributes.get('bsi::ifc::prop::IsExternal') === false)).toBe(true);
    const noDigest = text.replace(/"stepDigest":"[^"]+",/, '');
    expect(noDigest).not.toEqual(text);
    const noDigestRes = new Ifc5Exporter(await parseStep(new TextEncoder().encode(noDigest))).export({ preserveStep: true });
    expect((JSON.parse(noDigestRes.content) as Record<string, unknown>).customMeta).toBeUndefined();

    // Re-hydrated PnIndex remapping, IFC4X3 TagList slot, and malformed STEP geometry rejection
    const pnText = text.replace('((1,2,3),(1,3,4)),$);', '((4,3,2),(4,2,1)),(4,3,2,1));').replace(/IFCCARTESIANPOINTLIST3D\(\(([^;]+)\)\);/, "IFCCARTESIANPOINTLIST3D(($1),('a','b','c','d'));");
    const pnRestored = JSON.parse(new Ifc5Exporter(await parseStep(new TextEncoder().encode(pnText))).export({ preserveStep: true }).content) as IfcxFile;
    expect(pnRestored.data.find((n) => n.path === 'wall-1' && n.attributes?.['acme::custom::note'] === null)?.attributes?.[ATTR.MESH]).toEqual(TRI);
    const badIdxText = text.replace('((1,2,3),(1,3,4)),$);', '((-1,2,3),(1,3,4)),$);');
    const badCommaText = text.replace('((1,2,3),(1,3,4)),$);', '((1,2,3),(1,3,4)),(1,2,3,4,));');
    const emptyTagText = text.replace(/IFCCARTESIANPOINTLIST3D\(\(([^;]+)\)\);/, 'IFCCARTESIANPOINTLIST3D(($1),());');
    await expect(parseStep(new TextEncoder().encode(badIdxText)).then((s) => new Ifc5Exporter(s).export({ preserveStep: true }))).rejects.toThrow(/IFCTRIANGULATEDFACESET/);
    await expect(parseStep(new TextEncoder().encode(badCommaText)).then((s) => new Ifc5Exporter(s).export({ preserveStep: true }))).rejects.toThrow(/PnIndex/);
    await expect(parseStep(new TextEncoder().encode(emptyTagText)).then((s) => new Ifc5Exporter(s).export({ preserveStep: true }))).rejects.toThrow(/TagList/);
  });

  it('attaches post-order child meshes and inherited properties/meshes on hello-wall.ifcx', async () => {
    const hwPath = resolve(__dirname, '../../../apps/viewer/public/samples/hello-wall.ifcx');
    const hwStep = exportIfcxToStep(new Uint8Array(readFileSync(hwPath)));
    const text = new TextDecoder().decode(hwStep.content);
    expect(text).toMatch(/IFCWALL\([^;]*,#\d+,#\d+,\$/); expect(text).toMatch(/IFCWINDOW\([^;]*,#\d+,#\d+,\$/);
    // Reconcile inherited flat Pset_Ifc5Properties edit + delete on inheriting Window instance (NOT prototype)
    const hwStore = await parseStep(hwStep.content), hwView = new MutablePropertyView(hwStore.properties, 'hw');
    hwView.setOnDemandExtractor((id) => extractPropertiesOnDemand(hwStore, id));
    const winId = hwStore.entities.getExpressIdByGlobalId('0iBLIV_VvE8eMGLY$QWQQG');
    expect(winId).toBeGreaterThan(0);
    hwView.setProperty(winId, 'Pset_Ifc5Properties', 'Height', 2.5, PropertyValueType.Real);
    hwView.deleteProperty(winId, 'Pset_Ifc5Properties', 'Volume');
    const hwComp = composeIfcx(JSON.parse(new Ifc5Exporter(hwStore, null, hwView).export({ preserveStep: true }).content) as IfcxFile);
    const winAttrs = hwComp.get('2c2d549f-f9fe-4e22-8590-562fda81a690')?.attributes;
    expect(winAttrs?.get('bsi::ifc::prop::Height')).toBe(2.5); expect(winAttrs?.has('bsi::ifc::prop::Volume')).toBe(false);
    expect(winAttrs?.has('bsi::ifc::v5a::Pset_Ifc5Properties::Height')).toBe(false);
    expect(hwComp.get('25503984-6605-43a1-8597-eae657ff5bea')?.attributes.get('bsi::ifc::prop::Height')).toBe(1.2);
  });

  it('reconciles STEP edits across collisions, uppercase UUIDs, empty paths, undo, properties, psets, and deletions', async () => {
    const upperUuid = 'A1B2C3D4-E5F6-4789-ABCD-EF0123456789', lowerUuid = 'a1b2c3d4-e5f6-4789-abcd-ef0123456789';
    const longWallName = `L${'b'.repeat(270)}`, longProp = `Prop${'x'.repeat(260)}`, longPset = `Pset_${'p'.repeat(260)}`;
    const frag: IfcxFile = {
      header: { id: 'frag', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: 'not-a-date' },
      imports: [], schemas: {},
      data: [
        { path: 'mesh-proto', attributes: { [ATTR.MESH]: TRI } },
        { path: 'site-a', children: { b: 'site-b' }, attributes: { [ATTR.CLASS]: { code: 'IfcSite', uri: 'u' }, 'bsi::ifc::prop::Name': 'A' } },
        { path: 'site-b', children: { a: 'site-a' }, attributes: { [ATTR.CLASS]: { code: 'IfcBuilding', uri: 'u' }, 'bsi::ifc::prop::Name': 'B' } },
        { path: lowerUuid, inherits: { m: 'mesh-proto' }, attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::Name': 'WallUUID', 'bsi::ifc::v5a::Pset_WallCommon::IsExternal': true, 'bsi::ifc::v5a::Pset_WallCommon::FireRating': 'REI60' } },
        { path: '2XiiFKvVP7YR_hvG4ZPMbf', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::Name': 'WallGUID', 'bsi::ifc::prop::Height': 3.2 } },
        { path: upperUuid, attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::Name': 'WallUpper' } },
        { path: '', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::Name': 'WallEmpty' } },
        { path: 'long-wall', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::Name': longWallName, [`bsi::ifc::v5a::Pset_WallCommon::${longProp}A`]: 42, [`bsi::ifc::v5a::Pset_WallCommon::${longProp}B`]: 99, [`bsi::ifc::v5a::${longPset}A::Old`]: 1 } },
        { path: 'del-wall', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::Name': 'ToDelete' } },
      ],
    };

    const fragStep = exportIfcxToStep(frag);
    expect(new TextDecoder().decode(fragStep.content)).toMatch(/IFCWALL\([^;]*'WallUUID'[^;]*,#\d+,#\d+,\$/);
    const store = await parseStep(fragStep.content);
    const idByName = (prefix: string): number => {
      for (let i = 0; i < store.entities.count; i++) if (store.entities.getName(store.entities.expressId[i]).startsWith(prefix)) return store.entities.expressId[i];
      throw new Error(`Missing ${prefix}`);
    };
    const view = new MutablePropertyView(store.properties, 'test');
    view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    view.setAttributeExtractor((id, attr) => (attr === 'Name' ? store.entities.getName(id) : null));
    const uuidId = idByName('WallUUID'), longId = idByName('Lbbb');
    view.setAttribute(uuidId, 'Name', 'EditedUUID'); view.deletePropertySet(uuidId, 'Pset_WallCommon');
    view.createPropertySet(uuidId, 'Pset_WallCommon', [{ name: 'IsExternal', value: false, type: PropertyValueType.Boolean }]);
    view.deletePropertySet(idByName('WallGUID'), 'Pset_Ifc5Properties');
    view.setProperty(idByName('WallUpper'), 'Pset_Ifc5Properties', 'Name', 'V5aOnly', PropertyValueType.Label);
    view.setAttribute(idByName('WallUpper'), 'Name', 'EditedUpper'); view.setAttribute(idByName('WallEmpty'), 'Name', 'EditedEmpty');
    view.setAttribute(longId, 'Name', 'Temp'); view.setAttribute(longId, 'Name', store.entities.getName(longId)); view.setAttribute(longId, 'Description', 'DescOnly');
    const stepPropA = `${longProp}A`.slice(0, 255), stepPropB = `${`${longProp}B`.slice(0, 253)}_2`, stepLongPset = `${longPset}A`.slice(0, 255);
    view.setProperty(longId, 'Pset_WallCommon', stepPropA, 777, PropertyValueType.Integer); view.deleteProperty(longId, 'Pset_WallCommon', stepPropB);
    view.deletePropertySet(longId, stepLongPset); view.createPropertySet(longId, stepLongPset, [{ name: 'Added', value: 5, type: PropertyValueType.Integer }]);
    view.deleteEntity(idByName('ToDelete'));

    const comp = composeIfcx(JSON.parse(new Ifc5Exporter(store, null, view).export({ preserveStep: true }).content) as IfcxFile);
    expect(comp.get(lowerUuid)?.attributes.get('bsi::ifc::prop::Name')).toBe('EditedUUID');
    expect(comp.get(lowerUuid)?.attributes.get('bsi::ifc::v5a::Pset_WallCommon::IsExternal')).toBe(false);
    expect(comp.get(lowerUuid)?.attributes.has('bsi::ifc::v5a::Pset_WallCommon::FireRating')).toBe(false);
    expect(comp.get('2XiiFKvVP7YR_hvG4ZPMbf')?.attributes.get('bsi::ifc::prop::Name')).toBe('WallGUID');
    expect(comp.get('2XiiFKvVP7YR_hvG4ZPMbf')?.attributes.has('bsi::ifc::prop::Height')).toBe(false);
    expect(comp.get(upperUuid)?.attributes.get('bsi::ifc::prop::Name')).toBe('EditedUpper');
    expect(comp.get(upperUuid)?.attributes.get('bsi::ifc::v5a::Pset_Ifc5Properties::Name')).toBe('V5aOnly');
    expect(comp.get('')?.attributes.get('bsi::ifc::prop::Name')).toBe('EditedEmpty');
    const longAttrs = comp.get('long-wall')?.attributes;
    expect(longAttrs?.get('bsi::ifc::prop::Name')).toBe(longWallName); expect(longAttrs?.get('bsi::ifc::prop::Description')).toBe('DescOnly');
    expect(longAttrs?.get(`bsi::ifc::v5a::Pset_WallCommon::${longProp}A`)).toBe(777); expect(longAttrs?.has(`bsi::ifc::v5a::Pset_WallCommon::${stepPropA}`)).toBe(false);
    expect(longAttrs?.has(`bsi::ifc::v5a::Pset_WallCommon::${longProp}B`)).toBe(false);
    expect(longAttrs?.has(`bsi::ifc::v5a::${longPset}A::Old`)).toBe(false); expect(longAttrs?.get(`bsi::ifc::v5a::${longPset}A::Added`)).toBe(5);
    expect(comp.has('del-wall')).toBe(false);
  });

  it('restores IFCX with a selective detach, which removes only the uniquely named set (#13912)', async () => {
    const frag: IfcxFile = {
      header: { id: 'frag', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: 'not-a-date' },
      imports: [], schemas: {},
      data: [{ path: 'wall', attributes: {
        [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::Name': 'Wall',
        'bsi::ifc::v5a::Pset_WallCommon::IsExternal': true, 'bsi::ifc::v5a::Pset_Custom::Note': 'keep',
      } }],
    };
    const store = await parseStep(exportIfcxToStep(frag).content);
    const view = new MutablePropertyView(store.properties, 'test');
    view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    const wallId = store.entities.expressId[[...Array(store.entities.count).keys()].find((i) => store.entities.getName(store.entities.expressId[i]) === 'Wall')!];
    const common = view.getForEntity(wallId).find((set) => set.name === 'Pset_WallCommon')!;
    view.deletePropertySet(wallId, 'Pset_WallCommon', { globalId: common.globalId });
    // IFCX -> STEP gives each element unique set names, so the restore path stays exact.
    expect(extractPropertiesOnDemand(store, wallId).filter((set) => set.name === 'Pset_WallCommon')).toHaveLength(1);
    const restored = tryRestoreIfcxFromStep(store, view, { preserveStep: true });
    expect(restored).toBeDefined();
    const wall = composeIfcx(JSON.parse(restored!.content) as IfcxFile).get('wall')!;
    expect(wall.attributes.has('bsi::ifc::v5a::Pset_WallCommon::IsExternal')).toBe(false);
    expect(wall.attributes.get('bsi::ifc::v5a::Pset_Custom::Note')).toBe('keep');
  });

  it.each([
    ['before the extractor is installed', false],
    ['after the extractor is installed', true],
  ])('keeps a namesake in restored IFCX when a detach replayed %s matches no set (#13829)', async (_when, installed) => {
    const isExternal = 'bsi::ifc::v5a::Pset_WallCommon::IsExternal';
    const store = await parseStep(exportIfcxToStep({
      header: { id: 'frag', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: 'not-a-date' },
      imports: [], schemas: {},
      data: [{ path: 'wall', attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::Name': 'Wall', [isExternal]: true } }],
    }).content);
    const wallId = store.entities.expressId[[...Array(store.entities.count).keys()].find((i) => store.entities.getName(store.entities.expressId[i]) === 'Wall')!];
    const journal = new MutablePropertyView(null, 'test');
    journal.deletePropertySet(wallId, 'Pset_WallCommon', { globalId: 'absent' });
    const view = new MutablePropertyView(store.properties, 'test');
    const install = () => view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
    if (installed) install();
    view.importMutations(journal.exportMutations());
    if (!installed) install();
    expect(view.getForEntity(wallId).map((set) => set.name)).toContain('Pset_WallCommon');
    const restored = tryRestoreIfcxFromStep(store, view, { preserveStep: true });
    expect(composeIfcx(JSON.parse(restored!.content) as IfcxFile).get('wall')!.attributes.get(isExternal)).toBe(true);
  });

  it('refuses direct non-IFC4 target schema for native IFCX', () => {
    expect(() => exportIfcxToStep(makeNativeIfcx(), { schema: 'IFC2X3' })).toThrow(/Native IFCX converts to IFC4 directly/);
  });
});
