/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { ATTR, composeIfcx, type IfcxFile } from '@ifc-lite/ifcx';
import { Ifc5Exporter, exportIfcxToStep } from './ifc5-exporter.js';

function makeNativeIfcx(): IfcxFile {
  const longName = `W${'a'.repeat(270)}`;
  const longProp = `Prop${'x'.repeat(260)}`;
  return {
    header: {
      id: 'native-ifcx-test',
      ifcxVersion: 'ifcx_alpha',
      dataVersion: '1.0.0',
      author: 'test-author',
      timestamp: '2026-06-01T12:00:00Z',
    },
    imports: [{ uri: 'https://ifcx.dev/@standards.buildingsmart.org/ifc/core/ifc@v5a.ifcx' }],
    schemas: {
      'acme::custom::note': { value: { dataType: 'String' } },
    },
    data: [
      {
        path: 'proj-root',
        children: { building: 'bldg-1', proto: 'style-proto' },
        attributes: {
          [ATTR.CLASS]: { code: 'IfcProject', uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/IfcProject' },
          'bsi::ifc::prop::Name': 'Native Project',
          'bsi::ifc::prop::Description': 'Root project description',
          'ifclite::georeference::v1': {
            IfcProjectedCRS: { Name: 'EPSG:2056' },
            IfcMapConversion: { Eastings: 2600000.5, Northings: 1200000.25, OrthogonalHeight: 420.1, XAxisAbscissa: 1, XAxisOrdinate: 0, Scale: 1 },
          },
        },
      },
      {
        path: 'style-proto',
        attributes: {
          [ATTR.DIFFUSE_COLOR]: [0.8, 0.2, 0.1],
          [ATTR.OPACITY]: 0.75,
        },
      },
      {
        path: 'bldg-1',
        children: { wall: 'wall-1', opening: 'open-1', rawMesh: 'mesh-only', quad: 'quad-node' },
        attributes: {
          [ATTR.CLASS]: { code: 'IfcBuilding', uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/IfcBuilding' },
          'bsi::ifc::prop::Name': 'Main Building',
        },
      },
      {
        path: 'wall-1',
        inherits: { style: 'style-proto' },
        attributes: {
          [ATTR.CLASS]: { code: 'IfcWallStandardCase', uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/IfcWall' },
          'bsi::ifc::prop::Name': longName,
          'bsi::ifc::prop::Description': 'Exterior wall',
          'bsi::ifc::v5a::prop::Pset_WallCommon::IsExternal': true,
          [`bsi::ifc::v5a::prop::Pset_WallCommon::${longProp}A`]: 42,
          [`bsi::ifc::v5a::prop::Pset_WallCommon::${longProp}B`]: 99,
          [ATTR.MATERIAL]: { code: 'Concrete', uri: 'https://example.org/mat/concrete' },
          [ATTR.TRANSFORM]: { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [10.5, -2.25, 0, 1]] },
          // Superseded historical mesh layer (overridden by next layer for wall-1)
          [ATTR.MESH]: { points: [[9, 9, 9], [10, 9, 9], [9, 10, 9]], faceVertexIndices: [0, 1, 2] },
          'acme::custom::note': 'layer-1',
        },
      },
      {
        path: 'wall-1',
        attributes: {
          [ATTR.MESH]: { points: [[0, 0, 0], [4.125, 0, 0], [4.125, 0, 3], [0, 0, 3]], faceVertexIndices: [0, 1, 2, 0, 2, 3] },
          'acme::custom::note': null,
        },
      },
      {
        path: 'open-1',
        attributes: {
          [ATTR.CLASS]: { code: 'IfcOpeningElement', uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/IfcOpeningElement' },
          [ATTR.MESH]: { $stepMeshRef: 999 }, // Literal sentinel-like object must round-trip untouched
        },
      },
      {
        path: 'mesh-only',
        attributes: {
          [ATTR.MESH]: { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] },
        },
      },
      {
        path: 'quad-node',
        attributes: {
          [ATTR.CLASS]: { code: 'IfcBridgePart', uri: 'https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/IfcBridgePart' },
          [ATTR.MESH]: { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2, 3], faceVertexCounts: [4] },
        },
      },
    ],
  };
}

describe('Native IFCX -> IFC4 -> IFCX lossless round-trip', () => {
  it('emits native IFC4 STEP entities and restores exact IFCX layers without duplicating mesh floats', async () => {
    const doc = makeNativeIfcx();
    const step = exportIfcxToStep(doc, { timeStamp: '2026-06-01T12:00:00' });
    expect(step.sourceSchema).toBe('IFC5');
    expect(step.targetSchema).toBe('IFC4');
    const stepText = new TextDecoder().decode(step.content);

    expect(stepText).toContain("FILE_SCHEMA(('IFC4'));");
    expect(stepText).toContain('IFCPROJECT(');
    expect(stepText).toContain('IFCBUILDING(');
    expect(stepText).toContain('IFCWALL(');
    expect(stepText).toContain('IFCMAPCONVERSION(');
    expect(stepText).toContain('IFCPROJECTEDCRS(');
    expect(stepText).toContain('IFCMATERIAL(');
    expect(stepText).toContain('IFCSTYLEDITEM(');
    expect(stepText).toContain('IFCTRIANGULATEDFACESET(');
    expect(stepText).toContain("'IfcLite_IfcxDocument'");
    // IfcOpeningElement and IFC4X3-only IfcBridgePart fall back to named IfcBuildingElementProxy
    expect(stepText).not.toContain('IFCOPENINGELEMENT(');
    expect(stepText).toContain("'IfcOpeningElement'");
    expect(stepText).toContain("'IfcBridgePart'");
    // Active mesh coordinates (4.125) are stored ONLY in IFCCARTESIANPOINTLIST3D, not duplicated inside IfcLite_IfcxDocument
    const psetIdx = stepText.indexOf('IfcxChunk_0');
    expect(psetIdx).toBeGreaterThan(0);
    expect(stepText.slice(0, psetIdx)).toContain('4.125');
    expect(stepText.slice(psetIdx)).not.toContain('4.125');

    // Parse back through IfcParser and export to IFC5 with preserveStep: true
    const store = await new IfcParser().parseColumnar(
      step.content.buffer.slice(step.content.byteOffset, step.content.byteOffset + step.content.byteLength) as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const restored = new Ifc5Exporter(store).export({ preserveStep: true });
    const after = JSON.parse(restored.content) as IfcxFile;

    expect(after.header).toEqual(doc.header);
    expect(after.imports).toEqual(doc.imports);
    expect(after.schemas).toEqual(doc.schemas);
    expect(after.data).toEqual(doc.data);
    expect(restored.stats.meshCount).toBe(2); // active wall-1 + mesh-only hydrated from STEP

    // Composed graph matches identically including null tombstones and literal $stepMeshRef object
    const compBefore = composeIfcx(doc);
    const compAfter = composeIfcx(after);
    expect(compAfter.size).toBe(compBefore.size);
    expect(compAfter.get('wall-1')?.attributes.has('acme::custom::note')).toBe(false);
    expect(compAfter.get('open-1')?.attributes.get(ATTR.MESH)).toEqual({ $stepMeshRef: 999 });
  });

  it('handles fragments without IfcProject, cyclic spatial children, and STEP MutablePropertyView edits', async () => {
    const fragment: IfcxFile = {
      header: { id: 'frag', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: '', timestamp: '' },
      imports: [],
      schemas: {},
      data: [
        {
          path: 'site-a',
          children: { b: 'site-b' },
          attributes: { [ATTR.CLASS]: { code: 'IfcSite', uri: 'u' }, 'bsi::ifc::prop::Name': 'Site A' },
        },
        {
          path: 'site-b',
          children: { a: 'site-a', wall: 'custom-wall-path' },
          attributes: { [ATTR.CLASS]: { code: 'IfcBuilding', uri: 'u' }, 'bsi::ifc::prop::Name': 'Bldg B' },
        },
        {
          path: 'custom-wall-path',
          attributes: { [ATTR.CLASS]: { code: 'IfcWall', uri: 'u' }, 'bsi::ifc::prop::Name': 'Before' },
        },
      ],
    };

    const step = exportIfcxToStep(fragment);
    const store = await new IfcParser().parseColumnar(
      step.content.buffer.slice(step.content.byteOffset, step.content.byteOffset + step.content.byteLength) as ArrayBuffer,
      { disableWorkerScan: true },
    );

    // Mutate the wall's Name in STEP and verify reconciliation back onto non-UUID IFCX path
    let wallId = -1;
    for (let i = 0; i < store.entities.count; i++) {
      if (store.entities.getName(store.entities.expressId[i]) === 'Before') {
        wallId = store.entities.expressId[i];
        break;
      }
    }
    expect(wallId).toBeGreaterThan(0);

    const view = new MutablePropertyView(store.properties, 'test-model');
    view.setAttribute(wallId, 'Name', 'Renamed In STEP');
    view.setAttribute(wallId, 'Description', 'Added In STEP');

    const restored = new Ifc5Exporter(store, null, view).export({ preserveStep: true });
    const after = JSON.parse(restored.content) as IfcxFile;
    const composed = composeIfcx(after);
    expect(composed.get('custom-wall-path')?.attributes.get('bsi::ifc::prop::Name')).toBe('Renamed In STEP');
    expect(composed.get('custom-wall-path')?.attributes.get('bsi::ifc::prop::Description')).toBe('Added In STEP');
  });

  it('refuses direct non-IFC4 target schema for native IFCX', () => {
    const doc = makeNativeIfcx();
    expect(() => exportIfcxToStep(doc, { schema: 'IFC2X3' })).toThrow(/Native IFCX converts to IFC4 directly/);
  });
});
