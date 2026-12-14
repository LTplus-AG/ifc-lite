/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `Metadata.json` serializer for `.bos` Parquet exports.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { GeometryResult } from '@ifc-lite/geometry';
import { renderFrameCoordinateSpace, renderFrameYupToWorldMatrix } from '@ifc-lite/geometry/world-frame';

/** Serialize BOS archive `Metadata.json` statistics and coordinate frame descriptor. */
export function buildParquetMetadata(
  store: IfcDataStore,
  geometryResult: GeometryResult | undefined,
  relationshipCount: number,
  propertyCount: number,
  geometryWritten: boolean,
): Uint8Array {
  const metadata: Record<string, unknown> = {
    version: '2.0.0',
    generator: 'IFC-Lite',
    sourceFile: {
      size: store.fileSize,
      schema: store.schemaVersion,
      entityCount: store.entityCount,
    },
    export: {
      timestamp: new Date().toISOString(),
      format: 'ara3d-bos-compatible',
    },
    statistics: {
      meshCount: geometryResult?.meshes.length ?? 0,
      vertexCount: geometryResult ? geometryResult.totalVertices : 0,
      triangleCount: geometryResult ? geometryResult.totalTriangles : 0,
      propertyCount,
      relationshipCount, // distinct exported IfcRel records, not raw edges (#3760/#4205)
    },
  };

  if (geometryWritten && geometryResult) {
    // The vertex columns are the viewer's render-frame meshes (Y-up,
    // RTC-shifted), not IFC world. Say so, with the way back, in the
    // same keys the Rust BOS writer uses (`parquet_bos.rs`): `world =
    // M * [x, y, z, 1]`, M column-major f64 in IFC Z-up metres. The
    // basis swap is folded into M, so `vertexAxes` is informational (#7734).
    const frame = geometryResult.coordinateInfo;
    metadata.meshCoordinateSpace = renderFrameCoordinateSpace(frame);
    metadata.vertexAxes = 'y_up';
    metadata.worldTransform = renderFrameYupToWorldMatrix(frame);
  }

  return new TextEncoder().encode(JSON.stringify(metadata, null, 2));
}
