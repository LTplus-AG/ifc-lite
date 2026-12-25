/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Grid lines, grid bubbles, symbolic annotations, 2D drawing grids, and 3D
 * IfcAlignment centerlines must follow federation alignment (`instanceAlignment`),
 * manual heading rotation, and manual translation in the exact same order as
 * the model's meshes and repeated parts (#15099).
 */

import '@/test/setup-dom.js';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import type { CoordinateInfo, GeometryResult, MeshData } from '@ifc-lite/geometry';
import { emptyInstanceExtent } from '@ifc-lite/renderer/core';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import { useViewerStore } from '@/store';
import type { FederatedModel, PreAlignmentSnapshot } from '@/store/types';
import { __setOverlayWorkerFactoryForTest } from '@/lib/overlay-parse/index.js';
import { createEmptyFlatSymbolic, type FlatSymbolic } from '@/lib/overlay-parse/symbolic-flat.js';
import { overlayRtcContextFor } from '@/lib/overlay-parse/rtc-context.js';
import { drawingWithGrid } from '@/lib/drawing/drawing-with-grid.js';
import type { SymbolicDrawingLine } from '@/lib/overlay-parse/symbolic-drawing-lines.js';
import { InstanceAlignmentPass } from '@/lib/geo/instance-alignment.js';
import { toRenderTranslation, type Translation } from '@/lib/model-placement/translation.js';
import type { ModelRotation } from '@/lib/model-placement/rotation.js';
import { type RendererLineVertices } from '@/lib/renderer/line-overlay-rte.js';
import { alignGeometryToReference, extractModelSpatialPlacement } from './ingest/federationAlign.js';
import { convergeFederationRtcFrame } from './ingest/federationRtcRebase.js';
import { elevationRebaseFor } from './symbolic-parse-cache-frame.js';
import {
  __resetSymbolicAnnotationsCacheForTests,
  getParseFor,
  subscribeToParseCache,
} from './symbolic-parse-cache.js';
import {
  useSymbolicAnnotations,
  useSymbolicAnnotationsForDrawing,
  useSymbolicAnnotationsRichData,
  type AnnotationFill3D,
  type AnnotationText3D,
  type DrawingAnnotationData,
} from './useSymbolicAnnotations.js';
import { useAlignmentLines3D } from './useAlignmentLines3D.js';

const DUPLEX_PATH = fileURLToPath(new URL('../../../../tests/models/ara3d/duplex.ifc', import.meta.url));
const SNOWDON_PATH = fileURLToPath(new URL('../../../../tests/models/various/01_Snowdon_Towers_Sample_Structural(1).ifc', import.meta.url));
const REQUIRE_FIXTURES = process.env.IFC_LITE_REQUIRE_FIXTURES === '1';
const FIXTURES_AVAILABLE = existsSync(DUPLEX_PATH) && existsSync(SNOWDON_PATH);

type Vec3Tuple = readonly [number, number, number];

function patchMapConversion(
  sourceText: string,
  eastings: number,
  northings: number,
  orthogonalHeight: number,
  xAxisAbscissa: number,
  xAxisOrdinate: number,
): Uint8Array {
  const withSchema = sourceText.replace(/FILE_SCHEMA\(\('[^']*'\)\);/, "FILE_SCHEMA(('IFC4'));");
  const ctxMatch = /(#\d+)\s*=\s*IFCGEOMETRICREPRESENTATIONCONTEXT\([^;]*'Model'[^;]*\);/i.exec(withSchema);
  assert.ok(ctxMatch, 'sample IFC must have a Model IfcGeometricRepresentationContext');
  const real = (v: number) => (Number.isInteger(v) ? `${v}.` : `${v}`);
  const geo = [
    "#99000001=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+','LN02',$,$,$);",
    `#99000002=IFCMAPCONVERSION(${ctxMatch[1]},#99000001,${real(eastings)},${real(northings)},${real(orthogonalHeight)},${real(xAxisAbscissa)},${real(xAxisOrdinate)},1.);`,
  ].join('\n');
  const endIdx = withSchema.lastIndexOf('ENDSEC;');
  assert.ok(endIdx > 0, 'sample IFC must contain ENDSEC;');
  return new TextEncoder().encode(`${withSchema.slice(0, endIdx)}${geo}\n${withSchema.slice(endIdx)}`);
}

function makeCoordinateInfo(
  originShift = { x: 0, y: 0, z: 0 },
  rtcOffset?: { x: number; y: number; z: number },
): CoordinateInfo {
  const box = { min: { x: 0, y: 0, z: -10 }, max: { x: 10, y: 4, z: 0 } };
  return {
    originShift,
    originalBounds: structuredClone(box),
    shiftedBounds: structuredClone(box),
    hasLargeCoordinates: Boolean(rtcOffset),
    ...(rtcOffset ? { wasmRtcOffset: { ...rtcOffset }, wasmRtcFrame: { ...rtcOffset, needsShift: true } } : {}),
  };
}

function makeProbeGeometry(
  expressId: number,
  point: Vec3Tuple,
  info: CoordinateInfo,
): GeometryResult {
  const mesh: MeshData = {
    expressId,
    positions: Float32Array.from([point[0], point[1], point[2], point[0] + 1, point[1], point[2], point[0], point[1] + 1, point[2]]),
    normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: Uint32Array.from([0, 1, 2]),
    color: [0.8, 0.8, 0.8, 1],
  };
  return {
    meshes: [mesh],
    totalTriangles: 1,
    totalVertices: 3,
    coordinateInfo: info,
  };
}

function unpackLineVertices(payload: RendererLineVertices): Vec3Tuple[] {
  const out: Vec3Tuple[] = [];
  const push = (verts: Float32Array, ox = 0, oy = 0, oz = 0) => {
    for (let i = 0; i + 2 < verts.length; i += 3) {
      out.push([ox + verts[i], oy + verts[i + 1], oz + verts[i + 2]]);
    }
  };
  if (payload instanceof Float32Array) {
    push(payload);
  } else if ('localVertices' in payload) {
    push(payload.localVertices, payload.origin[0], payload.origin[1], payload.origin[2]);
  } else {
    for (const part of payload) push(part.localVertices, part.origin[0], part.origin[1], part.origin[2]);
  }
  return out;
}

function applyManualPlacement(
  pt: Vec3Tuple,
  rotation?: ModelRotation,
  translation: Translation = [0, 0, 0],
): Vec3Tuple {
  let [x, y, z] = pt;
  if (rotation && rotation.angle !== 0) {
    const [px, , pz] = toRenderTranslation(rotation.pivot);
    const cos = Math.cos(rotation.angle);
    const sin = Math.sin(rotation.angle);
    const dx = x - px;
    const dz = z - pz;
    x = px + dx * cos + dz * sin;
    z = pz - dx * sin + dz * cos;
  }
  const [tx, ty, tz] = toRenderTranslation(translation);
  return [x + tx, y + ty, z + tz];
}

function assertPointClose(actual: Vec3Tuple, expected: Vec3Tuple, label: string, tol = 1e-3): void {
  const d = Math.hypot(actual[0] - expected[0], actual[1] - expected[1], actual[2] - expected[2]);
  assert.ok(d < tol, `${label}: got [${actual.join(', ')}], expected [${expected.join(', ')}] (dist=${d})`);
}

function assertPoint2DClose(
  actual: readonly [number, number],
  expected: readonly [number, number],
  label: string,
  tol = 1e-3,
): void {
  const d = Math.hypot(actual[0] - expected[0], actual[1] - expected[1]);
  assert.ok(d < tol, `${label}: got [${actual.join(', ')}], expected [${expected.join(', ')}] (dist=${d})`);
}

function sampleFlatSymbolic(storeyY: number): FlatSymbolic {
  const f = createEmptyFlatSymbolic();
  f.typeNames = ['IfcAnnotation', 'IfcGridAxis'];

  // One annotation line (owner 20) from (2, -3) to (6, -3), and one grid axis (owner 30) from (0, -4) to (10, -4).
  f.polyPoints = Float32Array.from([
    2, -3, 6, -3,
    0, -4, 10, -4,
  ]);
  f.polyStart = Uint32Array.from([0, 2, 4]);
  f.polyOwner = Uint32Array.from([20, 30]);
  f.polyWorldY = Float32Array.from([storeyY, storeyY]);
  f.polyFlags = Uint8Array.from([0, 0]);
  f.polyType = Uint16Array.from([0, 1]);

  // One annotation text + one grid bubble label pointing along +X (dir = [1, 0]).
  f.textContent = ['NOTE', 'A'];
  f.textAlignment = ['center', 'center'];
  f.textX = Float32Array.from([4, 10]);
  f.textY = Float32Array.from([-3, -4]);
  f.textDirX = Float32Array.from([1, 1]);
  f.textDirY = Float32Array.from([0, 0]);
  f.textHeight = Float32Array.from([0.5, 0.5]);
  f.textTargetPx = Float32Array.from([0, 14]);
  f.textColor = new Float32Array(8);
  f.textOwner = Uint32Array.from([20, 30]);
  f.textWorldY = Float32Array.from([storeyY, storeyY]);
  f.textType = Uint16Array.from([0, 1]);

  // One grid bubble triangle fill around (10, -4) and one hatched annotation fill around (2, -3).
  f.fillPoints = Float32Array.from([
    10, -4, 11, -4, 10, -3,
    2, -3, 4, -3, 2, -1,
  ]);
  f.fillPointStart = Uint32Array.from([0, 6, 12]);
  f.fillHoles = new Uint32Array(0);
  f.fillHoleStart = Uint32Array.from([0, 0, 0]);
  f.fillColor = new Float32Array(8);
  f.fillHatch = Float32Array.from([
    0, 0, NaN, 0,
    0.25, 0, Math.PI / 4, 1,
  ]);
  f.fillOwner = Uint32Array.from([30, 20]);
  f.fillWorldY = Float32Array.from([storeyY, storeyY]);
  f.fillFlags = Uint8Array.from([0, 1]);
  f.fillType = Uint16Array.from([1, 0]);

  return f;
}

function makeEmptyDrawing(): Drawing2D {
  return {
    config: { plane: { axis: 'y', position: 0, flipped: false } } as Drawing2D['config'],
    cutPolygons: [],
    projectionPolygons: [],
    lines: [],
    bounds: { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } },
    stats: { cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
  };
}

let root: Root | null = null;
let container: HTMLElement | null = null;
let restoreWorker: (() => void) | null = null;

function unmountProbe(): void {
  if (root && container) {
    const r = root;
    const c = container;
    act(() => r.unmount());
    c.remove();
  }
  root = null;
  container = null;
}

async function waitForSymbolicParse(store: IfcDataStore): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        unsubscribe();
        reject(new Error('symbolic parse did not finish'));
      }, 2_000);
      const check = () => {
        if (!getParseFor(store)) return;
        clearTimeout(timeout);
        unsubscribe();
        resolve();
      };
      const unsubscribe = subscribeToParseCache(check);
      check();
    });
  });
}

describe('aligned, turned and moved symbolic overlays and alignment lines (#15099)', () => {
  beforeEach(() => {
    __resetSymbolicAnnotationsCacheForTests();
    useViewerStore.getState().resetViewerState();
    useViewerStore.getState().clearAllModels();
  });

  afterEach(() => {
    unmountProbe();
    restoreWorker?.();
    restoreWorker = null;
    __resetSymbolicAnnotationsCacheForTests();
    useViewerStore.getState().resetViewerState();
    useViewerStore.getState().clearAllModels();
  });

  it(
    'aligns grid lines, grid bubbles, annotations and 2D drawing grids on duplex + Snowdon (#15099)',
    { skip: !REQUIRE_FIXTURES && !FIXTURES_AVAILABLE && 'public sample IFC fixtures missing' },
    async () => {
      assert.ok(FIXTURES_AVAILABLE, 'IFC_LITE_REQUIRE_FIXTURES=1 requires duplex.ifc and Snowdon sample');

      const [duplexRaw, snowdonRaw] = await Promise.all([
        readFile(DUPLEX_PATH, 'utf8'),
        readFile(SNOWDON_PATH, 'utf8'),
      ]);
      // Exact #15099 CH1903+ map conversion plus a +12 m vertical offset on Snowdon
      // so horizontal shift (~73 m), 37 deg rotation (0.8, 0.6), and elevation shift are all verified.
      const duplexBytes = patchMapConversion(duplexRaw, 2683000, 1248000, 400, 1, 0);
      const snowdonBytes = patchMapConversion(snowdonRaw, 2683070, 1248020, 412, 0.8, 0.6);

      const parser = new IfcParser();
      const [duplexStore, snowdonStore] = await Promise.all([
        parser.parseColumnar(duplexBytes.buffer as ArrayBuffer),
        parser.parseColumnar(snowdonBytes.buffer as ArrayBuffer),
      ]);

      const duplexGeom = makeProbeGeometry(1, [0, 0, 0], makeCoordinateInfo());
      const snowdonPreInfo = makeCoordinateInfo();
      const snowdonGeom = makeProbeGeometry(101, [0, 0, -4], structuredClone(snowdonPreInfo));
      const preSnapshot: PreAlignmentSnapshot = {
        positions: snowdonGeom.meshes.map((m) => new Float32Array(m.positions)),
        origins: snowdonGeom.meshes.map((m) => (m.origin ? [...m.origin] as [number, number, number] : undefined)),
        normals: snowdonGeom.meshes.map((m) => new Float32Array(m.normals)),
        geometryAabbs: snowdonGeom.meshes.map((m) => (m.geometryAabb ? structuredClone(m.geometryAabb) : undefined)),
        instancedGeometryAabbs: undefined,
        coordinateInfo: structuredClone(snowdonPreInfo),
      };

      const duplexRef = extractModelSpatialPlacement(duplexStore, duplexGeom.coordinateInfo);
      const snowdonSrc = extractModelSpatialPlacement(snowdonStore, snowdonGeom.coordinateInfo);
      assert.ok(duplexRef && snowdonSrc, 'patched duplex and Snowdon must yield real MapConversion placements');

      const instances = new InstanceAlignmentPass(() => emptyInstanceExtent());
      const status = await alignGeometryToReference(snowdonGeom, snowdonSrc, duplexRef, { instances });
      assert.equal(status, 'same-crs');
      const instanceAlignment = instances.record(status);
      assert.ok(instanceAlignment, 'same-crs alignment must record instanceAlignment');

      // Confirm Snowdon's mesh vertex (0, 0, -4) actually moved ~73 m and turned 37 deg + lifted 12 m.
      const m0 = snowdonGeom.meshes[0];
      const alignedMeshPt: Vec3Tuple = [
        m0.positions[0] + (m0.origin?.[0] ?? 0),
        m0.positions[1] + (m0.origin?.[1] ?? 0),
        m0.positions[2] + (m0.origin?.[2] ?? 0),
      ];
      const expectedGridStart = instanceAlignment.frame.map(0, 0, -4)!;
      assertPointClose(alignedMeshPt, expectedGridStart, 'aligned mesh matches instanceAlignment.frame.map');
      assert.ok(Math.hypot(alignedMeshPt[0], alignedMeshPt[2] + 4) > 65, 'Snowdon must shift ~73 m from duplex');

      const snowdonFlat = sampleFlatSymbolic(0);
      const prevFactory = __setOverlayWorkerFactoryForTest(() => {
        const w = {
          postMessage(req: { id: number; kind: string }) {
            setTimeout(() => {
              w.onmessage?.({ data: { id: req.id, ok: true, flat: snowdonFlat } });
            }, 0);
          },
          terminate() {},
          onmessage: null as ((event: { data: unknown }) => void) | null,
        };
        return w as unknown as Worker;
      });
      restoreWorker = () => { __setOverlayWorkerFactoryForTest(prevFactory); };

      const duplexModel: FederatedModel = {
        id: 'duplex',
        name: 'duplex.ifc',
        ifcDataStore: duplexStore,
        geometryResult: duplexGeom,
        visible: true,
        collapsed: false,
        schemaVersion: 'IFC4',
        loadedAt: 1,
        fileSize: duplexBytes.byteLength,
        idOffset: 0,
        maxExpressId: 1000,
        loadState: 'complete',
        federationAlignmentStatus: 'anchor',
      };
      const snowdonModel: FederatedModel = {
        id: 'snowdon',
        name: 'Snowdon.ifc',
        ifcDataStore: snowdonStore,
        geometryResult: snowdonGeom,
        visible: true,
        collapsed: false,
        schemaVersion: 'IFC4',
        loadedAt: 2,
        fileSize: snowdonBytes.byteLength,
        idOffset: 10_000,
        maxExpressId: 200_000,
        loadState: 'complete',
        federationAlignmentStatus: 'same-crs',
        preAlignment: preSnapshot,
        instanceAlignment,
      };
      useViewerStore.setState({
        models: new Map([['duplex', duplexModel], ['snowdon', snowdonModel]]),
        ifcDataStore: duplexStore,
        geometryResult: duplexGeom,
        loading: false,
        geometryStreamingActive: false,
        typeVisibility: { ...useViewerStore.getState().typeVisibility, ifcGrid: true, ifcAnnotations: true },
      } as never);

      let linesOut: { annotation: RendererLineVertices; grid: RendererLineVertices } | null = null;
      let richOut: { texts: readonly AnnotationText3D[]; fills: readonly AnnotationFill3D[] } | null = null;
      let drawingOut: DrawingAnnotationData | null = null;

      function Probe(): null {
        linesOut = useSymbolicAnnotations({ enabled: true, gridEnabled: true, fallbackY: 0 });
        richOut = useSymbolicAnnotationsRichData({ enabled: true, gridEnabled: true, fallbackY: 0 });
        drawingOut = useSymbolicAnnotationsForDrawing({
          enabled: true,
          axis: 'down',
          sectionPosWorld: 15,
          viewDepth: 10,
          flipped: false,
          fallbackY: 0,
        });
        return null;
      }

      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root!.render(<Probe />); });
      await waitForSymbolicParse(snowdonStore);

      const expectedGridEnd = instanceAlignment.frame.map(10, 0, -4)!;
      const expectedAnnStart = instanceAlignment.frame.map(2, 0, -3)!;
      const expectedAnnEnd = instanceAlignment.frame.map(6, 0, -3)!;

      // 1. 3D grid lines & annotation lines
      const gridVerts = unpackLineVertices(linesOut!.grid);
      assert.equal(gridVerts.length, 2, 'one aligned grid segment');
      assertPointClose(gridVerts[0], expectedGridStart, 'aligned grid line start');
      assertPointClose(gridVerts[1], expectedGridEnd, 'aligned grid line end');

      const annVerts = unpackLineVertices(linesOut!.annotation);
      assert.equal(annVerts.length, 2, 'one aligned annotation segment');
      assertPointClose(annVerts[0], expectedAnnStart, 'aligned annotation start');
      assertPointClose(annVerts[1], expectedAnnEnd, 'aligned annotation end');

      // 2. 3D grid bubble text (position + 37 deg rotated baseline direction) & fill
      const bubbleText = richOut!.texts.find((t) => t.content === 'A');
      assert.ok(bubbleText, 'grid bubble text A must be lifted');
      assertPointClose(bubbleText.origin, expectedGridEnd, 'aligned grid bubble origin');
      assertPoint2DClose([bubbleText.dirX, bubbleText.dirZ], [0.8, -0.6], 'aligned grid bubble direction');

      assert.equal(richOut!.fills.length, 2, 'annotation hatched fill and grid bubble fill must be lifted');
      const fill = richOut!.fills.find((entry) => !entry.definesExtent)!;
      assert.ok(fill.origin, 'aligned grid fill carries f64 RTE origin');
      const expectedFillPts = [[10, 0, -4], [11, 0, -4], [10, 0, -3]].map(
        ([x, y, z]) => instanceAlignment.frame.map(x, y, z)!,
      );
      for (let i = 0; i < 3; i++) {
        const wx = fill.origin[0] + fill.points[i * 2];
        const wy = fill.origin[1] + fill.worldY;
        const wz = fill.origin[2] + fill.points[i * 2 + 1];
        assertPointClose([wx, wy, wz], expectedFillPts[i], `aligned fill vertex ${i}`);
      }
      const hatched = richOut!.fills.find((entry) => entry.definesExtent)!;
      assert.ok(hatched.hatching, 'hatched annotation fill keeps hatching metadata');
      assert.ok(Math.abs(hatched.hatching.angle - Math.atan2(-0.6, 0.8)) < 1e-3, `aligned hatch angle got ${hatched.hatching.angle}`);
      const expectedSecondary = Math.atan2(
        -0.6 * Math.cos(Math.PI / 4) + 0.8 * Math.sin(Math.PI / 4),
        0.8 * Math.cos(Math.PI / 4) + 0.6 * Math.sin(Math.PI / 4),
      );
      assert.ok(Math.abs((hatched.hatching.angleSecondary ?? NaN) - expectedSecondary) < 1e-3, `aligned secondary hatch angle got ${hatched.hatching.angleSecondary}`);
      assert.ok(Math.abs(hatched.hatching.spacing - 0.25) < 1e-3, `aligned hatch spacing got ${hatched.hatching.spacing}`);

      // 3. 2D drawing overlay annotations (must pass the Y=12 m elevation slab, NOT stay at Y=0!)
      assert.equal(drawingOut!.lines.length, 2, '2D drawing overlay sees aligned annotation + grid line in elevated slab');
      const drawGridLine = drawingOut!.lines.find((l) => Math.hypot(l.line.start.x - expectedGridStart[0], l.line.start.y - expectedGridStart[2]) < 1e-2);
      assert.ok(drawGridLine, '2D drawing overlay grid line is at aligned plan coords');
      assertPoint2DClose([drawGridLine.line.end.x, drawGridLine.line.end.y], [expectedGridEnd[0], expectedGridEnd[2]], '2D drawing grid line end');

      // 4. 2D drawing grid symbols (`drawingWithGrid`)
      const symbolicLines: SymbolicDrawingLine[] = [{
        line: { start: { x: 0, y: -4 }, end: { x: 10, y: -4 } },
        category: 'silhouette',
        visibility: 'visible',
        entityId: 30,
        ifcType: 'IfcGridAxis',
        modelIndex: 1,
        depth: 0,
        worldY: 0,
        gridTag: 'A',
      }];
      const planDrawing = drawingWithGrid(makeEmptyDrawing(), symbolicLines, {
        axis: 'y',
        position: 12,
        flipped: false,
        custom: false,
        elevation: { min: 0, max: 20 },
        hiddenIds: new Set(),
        store: snowdonStore,
      });
      assert.equal(planDrawing.gridSymbols?.length, 1, 'plan drawing carries aligned grid symbol');
      const sym = planDrawing.gridSymbols![0];
      assertPoint2DClose([sym.line.start.x, sym.line.start.y], [expectedGridStart[0], expectedGridStart[2]], 'drawingWithGrid start');
      assertPoint2DClose([sym.line.end.x, sym.line.end.y], [expectedGridEnd[0], expectedGridEnd[2]], 'drawingWithGrid end');

      // 5. Turn by hand AND move by hand AFTER alignment (live preview, then committed).
      const rotation: ModelRotation = { angle: Math.PI / 2, pivot: [10, 5, 0] };
      const manualMove: Translation = [4, -3, 2];
      await act(async () => {
        useViewerStore.getState().setModelRotation(['snowdon'], rotation);
        useViewerStore.getState().openReposition(['snowdon']);
        useViewerStore.getState().previewModelTranslation(manualMove);
      });

      const expectedMovedStart = applyManualPlacement(expectedGridStart, rotation, manualMove);
      const expectedMovedEnd = applyManualPlacement(expectedGridEnd, rotation, manualMove);
      const previewVerts = unpackLineVertices(linesOut!.grid);
      assertPointClose(previewVerts[0], expectedMovedStart, 'aligned + turned + preview-moved grid start');
      assertPointClose(previewVerts[1], expectedMovedEnd, 'aligned + turned + preview-moved grid end');

      await act(async () => {
        useViewerStore.getState().applyModelTranslation();
      });
      const committedVerts = unpackLineVertices(linesOut!.grid);
      assertPointClose(committedVerts[0], expectedMovedStart, 'aligned + turned + committed-moved grid start');
      assertPointClose(committedVerts[1], expectedMovedEnd, 'aligned + turned + committed-moved grid end');

      // Baseline direction after 37 deg map rotation (0.8, -0.6) followed by +90 deg CCW manual turn:
      // (dx, dz) -> (dz, -dx) = (-0.6, -0.8)
      const movedBubble = richOut!.texts.find((t) => t.content === 'A');
      assert.ok(movedBubble, 'grid bubble survives turn + move');
      assertPointClose(movedBubble.origin, expectedMovedEnd, 'aligned + turned + moved bubble origin');
      assertPoint2DClose([movedBubble.dirX, movedBubble.dirZ], [-0.6, -0.8], 'aligned + turned + moved bubble direction');
      const movedHatched = richOut!.fills.find((entry) => entry.definesExtent)!;
      assert.ok(Math.abs(movedHatched.hatching!.angle - Math.atan2(-0.8, -0.6)) < 1e-3, `aligned + turned hatch angle got ${movedHatched.hatching!.angle}`);

      const movedPlan = drawingWithGrid(makeEmptyDrawing(), symbolicLines, {
        axis: 'y',
        position: 14,
        flipped: false,
        custom: false,
        elevation: { min: 0, max: 25 },
        hiddenIds: new Set(),
        store: snowdonStore,
      });
      const movedSym = movedPlan.gridSymbols![0];
      assertPoint2DClose([movedSym.line.start.x, movedSym.line.start.y], [expectedMovedStart[0], expectedMovedStart[2]], 'drawingWithGrid moved start');
      assertPoint2DClose([movedSym.line.end.x, movedSym.line.end.y], [expectedMovedEnd[0], expectedMovedEnd[2]], 'drawingWithGrid moved end');
    },
  );

  it('rotates grid lines, bubbles and 2D drawing grids when an unaligned model is turned by hand', async () => {
    const mockStore = {
      source: { contentKey: 'turned-only-grid-bytes', byteLength: 16, toTransferable: () => ({}) },
      entityIndex: { byType: new Map([['IFCGRIDAXIS', [30]]]) },
    } as unknown as IfcDataStore;
    const flat = sampleFlatSymbolic(2);
    const prevFactory = __setOverlayWorkerFactoryForTest(() => {
      const w = {
        postMessage(req: { id: number }) {
          setTimeout(() => { w.onmessage?.({ data: { id: req.id, ok: true, flat } }); }, 0);
        },
        terminate() {},
        onmessage: null as ((event: { data: unknown }) => void) | null,
      };
      return w as unknown as Worker;
    });
    restoreWorker = () => { __setOverlayWorkerFactoryForTest(prevFactory); };

    const model: FederatedModel = {
      id: 'solo',
      name: 'solo.ifc',
      ifcDataStore: mockStore,
      geometryResult: makeProbeGeometry(1, [0, 2, -4], makeCoordinateInfo()),
      visible: true,
      collapsed: false,
      schemaVersion: 'IFC4',
      loadedAt: 1,
      fileSize: 16,
      idOffset: 0,
      maxExpressId: 100,
      loadState: 'complete',
    };
    useViewerStore.setState({
      models: new Map([['solo', model]]),
      ifcDataStore: mockStore,
      geometryResult: model.geometryResult,
      loading: false,
      geometryStreamingActive: false,
      typeVisibility: { ...useViewerStore.getState().typeVisibility, ifcGrid: true, ifcAnnotations: true },
    } as never);

    let gridLines: RendererLineVertices = new Float32Array(0);
    let texts: readonly AnnotationText3D[] = [];
    function Probe(): null {
      gridLines = useSymbolicAnnotations({ enabled: false, gridEnabled: true, fallbackY: 2 }).grid;
      texts = useSymbolicAnnotationsRichData({ enabled: false, gridEnabled: true, fallbackY: 2 }).texts;
      return null;
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root!.render(<Probe />); });
    await waitForSymbolicParse(mockStore);

    const rotation: ModelRotation = { angle: Math.PI / 2, pivot: [2, 1, 0] };
    await act(async () => { useViewerStore.getState().setModelRotation(['solo'], rotation); });

    const expectedStart = applyManualPlacement([0, 2, -4], rotation);
    const expectedEnd = applyManualPlacement([10, 2, -4], rotation);
    const verts = unpackLineVertices(gridLines);
    assert.equal(verts.length, 2);
    assertPointClose(verts[0], expectedStart, 'turned-only grid start');
    assertPointClose(verts[1], expectedEnd, 'turned-only grid end');
    assert.equal(texts.length, 1);
    assertPointClose(texts[0].origin, expectedEnd, 'turned-only bubble origin');
    assertPoint2DClose([texts[0].dirX, texts[0].dirZ], [0, -1], 'turned-only bubble direction');

    const symbolicLines: SymbolicDrawingLine[] = [{
      line: { start: { x: 0, y: -4 }, end: { x: 10, y: -4 } },
      category: 'silhouette',
      visibility: 'visible',
      entityId: 30,
      ifcType: 'IfcGridAxis',
      modelIndex: 0,
      depth: 0,
      worldY: 2,
      gridTag: 'A',
    }];
    const drawing = drawingWithGrid(makeEmptyDrawing(), symbolicLines, {
      axis: 'y',
      position: 2,
      flipped: false,
      custom: false,
      elevation: { min: 0, max: 5 },
      hiddenIds: new Set(),
      store: mockStore,
    });
    assertPoint2DClose([drawing.gridSymbols![0].line.start.x, drawing.gridSymbols![0].line.start.y], [expectedStart[0], expectedStart[2]], 'turned-only drawingWithGrid start');
    assertPoint2DClose([drawing.gridSymbols![0].line.end.x, drawing.gridSymbols![0].line.end.y], [expectedEnd[0], expectedEnd[2]], 'turned-only drawingWithGrid end');
  });

  it('transforms 3D IfcAlignment centerlines through alignment, manual turn, manual move, and drops unmapped segments', async () => {
    const roadStore = {
      source: { contentKey: 'aligned-road-centerline-15099', byteLength: 32, toTransferable: () => ({}) },
      entityIndex: { byType: new Map([['IFCALIGNMENT', [50]]]) },
    } as unknown as IfcDataStore;

    // Two 3D segments: [0,1,0]->[10,1,-5] (valid) and [999,1,0]->[1000,1,0] (will map to null on partial map test).
    const rawVerts = Float32Array.from([
      0, 1, 0, 10, 1, -5,
      999, 1, 0, 1000, 1, 0,
    ]);
    const prevFactory = __setOverlayWorkerFactoryForTest(() => {
      const w = {
        postMessage(req: { id: number; kind: string }) {
          setTimeout(() => {
            if (req.kind === 'alignment-lines') {
              w.onmessage?.({ data: { id: req.id, ok: true, verts: rawVerts } });
            }
          }, 0);
        },
        terminate() {},
        onmessage: null as ((event: { data: unknown }) => void) | null,
      };
      return w as unknown as Worker;
    });
    restoreWorker = () => { __setOverlayWorkerFactoryForTest(prevFactory); };

    // Same-CRS CH1903+ map: shift (+70, +12, -20) and rotate 37 deg (cos=0.8, sin=0.6) in render XZ.
    const mapPoint = (x: number, y: number, z: number): [number, number, number] | null => {
      if (x > 500) return null;
      return [70 + 0.8 * x + 0.6 * z, y + 12, -20 - 0.6 * x + 0.8 * z];
    };

    const roadModel: FederatedModel = {
      id: 'road',
      name: 'road.ifc',
      ifcDataStore: roadStore,
      geometryResult: makeProbeGeometry(50, [0, 1, 0], makeCoordinateInfo()),
      visible: true,
      collapsed: false,
      schemaVersion: 'IFC4X3',
      loadedAt: 2,
      fileSize: 32,
      idOffset: 1000,
      maxExpressId: 2000,
      loadState: 'complete',
      federationAlignmentStatus: 'reprojected',
      instanceAlignment: { frame: { map: mapPoint }, oversized: new Set() },
    };
    useViewerStore.setState({
      models: new Map([['road', roadModel]]),
      ifcDataStore: roadStore,
      geometryResult: roadModel.geometryResult,
      loading: false,
      geometryStreamingActive: false,
    } as never);

    let alignmentOut: RendererLineVertices = new Float32Array(0);
    function Probe(): null {
      alignmentOut = useAlignmentLines3D();
      return null;
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root!.render(<Probe />); });
    // Let the async worker reply land and re-render.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });

    const alignedVerts = unpackLineVertices(alignmentOut);
    assert.equal(alignedVerts.length, 2, 'unmapped segment is dropped and valid segment survives');
    const aAligned = mapPoint(0, 1, 0)!;
    const bAligned = mapPoint(10, 1, -5)!;
    assertPointClose(alignedVerts[0], aAligned, 'aligned centerline start');
    assertPointClose(alignedVerts[1], bAligned, 'aligned centerline end');

    // Now turn by hand and move by hand after alignment.
    const rotation: ModelRotation = { angle: -Math.PI / 4, pivot: [5, -2, 0] };
    const move: Translation = [-3, 6, 1.5];
    await act(async () => {
      useViewerStore.getState().setModelRotation(['road'], rotation);
      useViewerStore.getState().openReposition(['road']);
      useViewerStore.getState().previewModelTranslation(move);
      useViewerStore.getState().applyModelTranslation();
    });

    const placedVerts = unpackLineVertices(alignmentOut);
    assert.equal(placedVerts.length, 2);
    assertPointClose(placedVerts[0], applyManualPlacement(aAligned, rotation, move), 'aligned + turned + moved centerline start');
    assertPointClose(placedVerts[1], applyManualPlacement(bAligned, rotation, move), 'aligned + turned + moved centerline end');
  });

  it('does not double-apply vertical alignment to loose overlays via post-alignment fallbackY and scales hatch spacing', async () => {
    const looseStore = {
      source: { contentKey: 'aligned-loose-fallback-15099', byteLength: 16, toTransferable: () => ({}) },
      entityIndex: { byType: new Map([['IFCGRIDAXIS', [30]], ['IFCANNOTATION', [20]]]) },
    } as unknown as IfcDataStore;
    // Loose (NaN worldY) grid + hatched annotation.
    const looseFlat = sampleFlatSymbolic(NaN);
    const prevFactory = __setOverlayWorkerFactoryForTest(() => {
      const w = {
        postMessage(req: { id: number }) {
          setTimeout(() => { w.onmessage?.({ data: { id: req.id, ok: true, flat: looseFlat } }); }, 0);
        },
        terminate() {},
        onmessage: null as ((event: { data: unknown }) => void) | null,
      };
      return w as unknown as Worker;
    });
    restoreWorker = () => { __setOverlayWorkerFactoryForTest(prevFactory); };

    // Pre-alignment Y bounds are [0, 4] (mid-Y = 2). Alignment lifts by +12 m and scales XZ by 1.5x,
    // so live shiftedBounds are [12, 16] (post-alignment scene fallbackY = 14).
    const preInfo = makeCoordinateInfo();
    const liveInfo = makeCoordinateInfo();
    liveInfo.shiftedBounds = { min: { x: 70, y: 12, z: -30 }, max: { x: 85, y: 16, z: -15 } };
    const scaledMap = (x: number, y: number, z: number): [number, number, number] => [70 + 1.5 * x, y + 12, -20 + 1.5 * z];

    const alignedModel: FederatedModel = {
      id: 'loose-aligned',
      name: 'loose.ifc',
      ifcDataStore: looseStore,
      geometryResult: makeProbeGeometry(1, [70, 12, -20], liveInfo),
      visible: true,
      collapsed: false,
      schemaVersion: 'IFC4',
      loadedAt: 2,
      fileSize: 16,
      idOffset: 1000,
      maxExpressId: 2000,
      loadState: 'complete',
      federationAlignmentStatus: 'reprojected',
      instanceAlignment: {
        frame: { map: scaledMap },
        oversized: new Set(),
        sourceCoordinateInfo: preInfo,
      },
    };
    useViewerStore.setState({
      models: new Map([['loose-aligned', alignedModel]]),
      ifcDataStore: looseStore,
      geometryResult: alignedModel.geometryResult,
      loading: false,
      geometryStreamingActive: false,
      typeVisibility: { ...useViewerStore.getState().typeVisibility, ifcGrid: true, ifcAnnotations: true },
    } as never);

    let gridOut: RendererLineVertices = new Float32Array(0);
    let richOut: { texts: readonly AnnotationText3D[]; fills: readonly AnnotationFill3D[] } | null = null;
    let drawingOut: DrawingAnnotationData | null = null;
    function Probe(): null {
      // Caller passes the POST-alignment scene fallbackY = 14 (as ViewportModelOverlaysActive does).
      gridOut = useSymbolicAnnotations({ enabled: true, gridEnabled: true, fallbackY: 14 }).grid;
      richOut = useSymbolicAnnotationsRichData({ enabled: true, gridEnabled: true, fallbackY: 14 });
      drawingOut = useSymbolicAnnotationsForDrawing({
        enabled: true,
        axis: 'down',
        sectionPosWorld: 15,
        viewDepth: 10,
        flipped: false,
        fallbackY: 14,
      });
      return null;
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root!.render(<Probe />); });
    await waitForSymbolicParse(looseStore);

    // Loose grid must lift from pre-alignment mid-Y (2) + 12 = 14 (NOT 14 + 12 = 26).
    const verts = unpackLineVertices(gridOut);
    assert.equal(verts.length, 2);
    assertPointClose(verts[0], [70, 14, -26], 'loose aligned grid start avoids double vertical shift');
    assertPointClose(verts[1], [85, 14, -26], 'loose aligned grid end avoids double vertical shift');
    // Stays inside the [5, 15] section slab instead of jumping to Y=26 outside it.
    assert.equal(drawingOut!.lines.length, 2, 'loose aligned overlays stay inside the aligned section slab');
    // Hatched fill spacing scales with the 1.5x map scale factor.
    const hatched = richOut!.fills.find((entry) => entry.definesExtent)!;
    assert.ok(Math.abs(hatched.hatching!.spacing - 0.375) < 1e-3, `scaled hatch spacing got ${hatched.hatching!.spacing}`);
  });

  it('keeps aligned overlay RTC/elevation frames in the model native frame across distant RTC rebase', () => {
    const refStore = { source: { contentKey: 'ref-rtc-15099', byteLength: 8 } } as unknown as IfcDataStore;
    const addedStore = { source: { contentKey: 'added-rtc-15099', byteLength: 8 } } as unknown as IfcDataStore;

    // Reference model stands on a distant 2.68M LV95 RTC anchor where f32 ULP is 0.25 m.
    const refInfo = makeCoordinateInfo({ x: 0, y: 0, z: 0 }, { x: 2_683_000, y: 1_248_000, z: 400 });
    // Added model has small local coordinates (own RTC 10, 20, 5; originShift.y = 3),
    // aligned onto refInfo (federationAlign drops wasmRtcFrame and copies refInfo's offsets).
    const preInfo = makeCoordinateInfo({ x: 0, y: 3, z: 0 }, { x: 10, y: 20, z: 5 });
    const alignedInfo: CoordinateInfo = {
      ...makeCoordinateInfo({ x: 0, y: 0, z: 0 }, { x: 2_683_000, y: 1_248_000, z: 400 }),
      wasmRtcFrame: undefined,
    };

    const preSnapshot: PreAlignmentSnapshot = {
      positions: [Float32Array.from([0, 0, 0])],
      origins: [[0, 0, 0]],
      normals: [Float32Array.from([0, 1, 0])],
      geometryAabbs: [undefined],
      instancedGeometryAabbs: undefined,
      coordinateInfo: structuredClone(preInfo),
    };

    // Map a pre-alignment render point into the aligned reference frame (+70, +12, -20).
    const originalMap = (x: number, y: number, z: number): [number, number, number] => [x + 70, y + 12, z - 20];

    const refModel: FederatedModel = {
      id: 'ref',
      name: 'ref.ifc',
      ifcDataStore: refStore,
      geometryResult: makeProbeGeometry(1, [0, 0, 0], refInfo),
      visible: true,
      collapsed: false,
      schemaVersion: 'IFC4',
      loadedAt: 1,
      fileSize: 8,
      idOffset: 0,
      maxExpressId: 10,
      loadState: 'complete',
      federationAlignmentStatus: 'anchor',
    };
    const addedModel: FederatedModel = {
      id: 'added',
      name: 'added.ifc',
      ifcDataStore: addedStore,
      geometryResult: makeProbeGeometry(2, [70, 12, -20], alignedInfo),
      visible: true,
      collapsed: false,
      schemaVersion: 'IFC4',
      loadedAt: 2,
      fileSize: 8,
      idOffset: 100,
      maxExpressId: 110,
      loadState: 'complete',
      federationAlignmentStatus: 'same-crs',
      preAlignment: preSnapshot,
      instanceAlignment: {
        frame: { map: originalMap },
        oversized: new Set(),
        sourceCoordinateInfo: structuredClone(preInfo),
      },
    };

    useViewerStore.setState({
      models: new Map([['ref', refModel], ['added', addedModel]]),
      ifcDataStore: refStore,
      geometryResult: refModel.geometryResult,
      loading: false,
    } as never);

    // 1. Before RTC convergence: overlayRtcContextFor & elevationRebaseFor read native sourceCoordinateInfo.
    const rtc = overlayRtcContextFor(addedStore);
    assert.equal(rtc.mode, 'explicit', 'aligned model must not fall back to standalone when sourceCoordinateInfo keeps wasmRtcFrame');
    assert.deepEqual(rtc.frame, { x: 10, y: 20, z: 5, needsShift: true });
    assert.deepEqual(elevationRebaseFor(addedStore), { primitive: 3, storeyTable: 8 });

    // 2. Run convergeFederationRtcFrame: preAlignment moves onto the 2.68M anchor for mesh restore,
    // while overlay parsing MUST keep the model's small native frame (10, 20, 5) to avoid f32 quantization,
    // and instanceAlignment.frame.map still maps native (0, 0, 0) -> (70, 12, -20).
    convergeFederationRtcFrame();

    const updated = useViewerStore.getState().models.get('added')!;
    assert.deepEqual(updated.preAlignment!.coordinateInfo.wasmRtcOffset, { x: 2_683_000, y: 1_248_000, z: 400 });
    const rtcAfter = overlayRtcContextFor(addedStore);
    assert.equal(rtcAfter.mode, 'explicit');
    assert.deepEqual(rtcAfter.frame, { x: 10, y: 20, z: 5, needsShift: true }, 'overlay parser must stay in native frame, never foreign 2.68M anchor');
    assert.deepEqual(elevationRebaseFor(addedStore), { primitive: 3, storeyTable: 8 });
    assertPointClose(updated.instanceAlignment!.frame.map(0, 0, 0)!, [70, 12, -20], 'native parse point still maps to exact live aligned coord');

    // 3. When live geometryResult ITSELF moves onto the 2.68M anchor (from 2_682_000, 1_247_000, 380 -> liveDelta = (1000, 20, -1000) Y-up),
    // sourceCoordinateInfo still stays at native (10, 20, 5) and instanceAlignment.frame.map shifts ONLY its output by -liveDelta.
    const bothStore = { source: { contentKey: 'both-rtc-15099', byteLength: 8 } } as unknown as IfcDataStore;
    const bothPreInfo = makeCoordinateInfo({ x: 0, y: 0, z: 0 }, { x: 10, y: 20, z: 5 });
    const bothLiveInfo: CoordinateInfo = {
      ...makeCoordinateInfo({ x: 0, y: 0, z: 0 }, { x: 2_682_000, y: 1_247_000, z: 380 }),
      wasmRtcFrame: undefined,
    };
    const bothGeom = makeProbeGeometry(3, [70, 12, -20], bothLiveInfo);
    const bothPre: PreAlignmentSnapshot = {
      positions: [Float32Array.from([0, 0, 0])],
      origins: [[0, 0, 0]],
      normals: [Float32Array.from([0, 1, 0])],
      geometryAabbs: [undefined],
      instancedGeometryAabbs: undefined,
      coordinateInfo: structuredClone(bothPreInfo),
    };
    const bothModel: FederatedModel = {
      id: 'both',
      name: 'both.ifc',
      ifcDataStore: bothStore,
      geometryResult: bothGeom,
      visible: true,
      collapsed: false,
      schemaVersion: 'IFC4',
      loadedAt: 3,
      fileSize: 8,
      idOffset: 200,
      maxExpressId: 210,
      loadState: 'complete',
      federationAlignmentStatus: 'same-crs',
      preAlignment: bothPre,
      instanceAlignment: {
        frame: { map: originalMap },
        oversized: new Set(),
        sourceCoordinateInfo: structuredClone(bothPreInfo),
      },
    };
    useViewerStore.setState({
      models: new Map([['ref', refModel], ['both', bothModel]]),
    } as never);

    convergeFederationRtcFrame();
    const updatedBoth = useViewerStore.getState().models.get('both')!;
    const bothRtc = overlayRtcContextFor(bothStore);
    assert.equal(bothRtc.mode, 'explicit');
    assert.deepEqual(bothRtc.frame, { x: 10, y: 20, z: 5, needsShift: true });
    // Live mesh shifted by -liveDelta = (-1000, -20, +1000) -> (-930, -8, 980); input remains native (0, 0, 0).
    assertPointClose(updatedBoth.instanceAlignment!.frame.map(0, 0, 0)!, [-930, -8, 980], 'rebased instanceAlignment shifts live output only');
  });
});
