/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { GeometryResult } from '@ifc-lite/geometry';
import { createEmptyBounds, type Bounds3D } from '../../utils/localParsingUtils.js';
import { placeAndAssignLandXmlComponents, type LandXmlGeometryComponent } from './landXmlComponentPlacement.js';
import { deriveLandXmlRenderFrameFromMeasurement, type LandXmlRenderFramePlan } from './landXmlRenderFrame.js';
import { sourceCoordinateInfo } from './landXmlSourceFrame.js';
import type { LandXmlTinDocument, LandXmlTinSurface, LandXmlUnitScales } from './landXmlSemantics.js';
import { buildLandXmlPipeComponents } from './landXmlPipeGeometry.js';
import { pipeRefusalWarnings } from './landXmlPipeWarnings.js';
import { fragmentLandXmlGeometryComponent } from './landXmlComponentFragmentation.js';
export {
  fragmentLandXmlGeometryComponent, MAX_LANDXML_COMPONENT_MESSAGE_BYTES,
  MAX_LANDXML_COMPONENT_TRANSFER_BYTES,
} from './landXmlComponentFragmentation.js';
export { connectedFaceComponents } from './landXmlFaceComponents.js';
import { connectedFaceComponents } from './landXmlFaceComponents.js';
import { precisionFaceBatches } from './landXmlPrecisionBatches.js';
import { buildLandXmlSurfaceMesh, buildLandXmlSurfacePointIndex } from './landXmlSurfaceMesh.js';
export { buildLandXmlSurfaceMesh } from './landXmlSurfaceMesh.js';
export type { LandXmlTinDocument, LandXmlTinSurface } from './landXmlSemantics.js';
export type LandXmlSourceBuffer = ArrayBuffer | SharedArrayBuffer;
export interface LandXmlGeometryPayload {
  geometryResult: GeometryResult;
  schemaVersion: 'IFC4';
  warnings: string[];
  surfaceNames: string[];
  /** Durable source records, independent of all mesh/component partitioning. */
  semanticDocument: LandXmlTinDocument;
}
export {
  buildLandXmlStreamedPipeComponents, completeLandXmlStreamedGeometry,
  type LandXmlStreamedComponent,
  type LandXmlStreamedSkippedComponent,
  type LandXmlStreamedSurfaceDiagnostics,
} from './landXmlStreamCompletion.js';
export interface LandXmlSurfaceComponentBuild {
  components: LandXmlGeometryComponent[];
  droppedDegenerateFaces: number;
  droppedPrecisionFaces: number;
}

export interface LandXmlGeometryPreflight {
  componentCount: number;
  frame: LandXmlRenderFramePlan | null;
}

const MAX_LANDXML_SURFACE_COMPONENT_TRIANGLES = 3_000;

function mergeLandXmlBounds(target: Bounds3D, source: Bounds3D): void {
  target.min.x = Math.min(target.min.x, source.min.x);
  target.min.y = Math.min(target.min.y, source.min.y);
  target.min.z = Math.min(target.min.z, source.min.z);
  target.max.x = Math.max(target.max.x, source.max.x);
  target.max.y = Math.max(target.max.y, source.max.y);
  target.max.z = Math.max(target.max.z, source.max.z);
}

/** The direct and cursor paths must reproduce one source-ordered envelope. */
export function preflightLandXmlGeometry(parsed: LandXmlTinDocument): LandXmlGeometryPreflight {
  const renderableSurfaces = parsed.surfaces.filter((surface) => (
    surface.renderState === 'rendered' && surface.faceVisibility.some(Boolean)
  ));
  if (renderableSurfaces.length > 0 && parsed.units === null) {
    throw new Error('LandXML has renderable TIN topology but no Units declaration');
  }
  let componentCount = 0;
  // Object indirection keeps the measurement callback's mutation visible to
  // TypeScript's control-flow analysis after the surface loops complete.
  const dominant: { value: LandXmlGeometryComponent | null } = { value: null };
  const sourceBounds = createEmptyBounds();
  const measure = (component: LandXmlGeometryComponent): void => {
    componentCount++;
    mergeLandXmlBounds(sourceBounds, component.bounds);
    if (dominant.value === null || component.mesh.indices.length > dominant.value.mesh.indices.length) dominant.value = component;
  };
  for (const surface of renderableSurfaces) {
    const built = buildLandXmlSurfaceComponents(surface, parsed.units!, componentCount + 1);
    for (const component of built.components) measure(component);
  }
  const pipes = buildLandXmlPipeComponents(parsed.pipeNetworks ?? null, componentCount + 1);
  for (const component of pipes.components) {
    for (const fragment of fragmentLandXmlGeometryComponent({
      ...component, surfaceName: component.name, surfaceSourceId: null, pipeSourceId: component.sourceId, renderedFaceSourceIds: [],
    })) measure(fragment);
  }
  return { componentCount, frame: dominant.value === null ? null : deriveLandXmlRenderFrameFromMeasurement(sourceBounds, dominant.value.bounds) };
}

function measureLandXmlPreflight(components: readonly LandXmlGeometryComponent[]): LandXmlGeometryPreflight {
  let dominant: LandXmlGeometryComponent | null = null;
  const sourceBounds = createEmptyBounds();
  for (let i = 0; i < components.length; i++) {
    const component = components[i]!;
    mergeLandXmlBounds(sourceBounds, component.bounds);
    if (dominant === null || component.mesh.indices.length > dominant.mesh.indices.length) {
      dominant = component;
    }
  }
  return {
    componentCount: components.length,
    frame: dominant === null ? null : deriveLandXmlRenderFrameFromMeasurement(sourceBounds, dominant.bounds),
  };
}

/** Build one surface's exact render components without assigning global ids. */
export function buildLandXmlSurfaceComponents(
  surface: LandXmlTinSurface,
  units: LandXmlUnitScales,
  firstExpressId: number,
): LandXmlSurfaceComponentBuild {
  const components: LandXmlGeometryComponent[] = [];
  let degenerateFaces = 0;
  let unrepresentableFaces = 0;
  const pointIndex = buildLandXmlSurfacePointIndex(surface, units.linearScaleToMeters, units.elevationScaleToMeters);
  const faceSourceId = new Map<LandXmlTinSurface['faces'][number], string>();
  const visibleFaces: LandXmlTinSurface['faces'] = [];
  for (let index = 0; index < surface.faces.length; index++) {
    const face = surface.faces[index]!;
    faceSourceId.set(face, surface.faceSourceIds[index]!);
    if (surface.faceVisibility[index]) visibleFaces.push(face);
  }
  for (const connectedFaces of connectedFaceComponents(visibleFaces)) {
    for (const precisionFaces of precisionFaceBatches(
      surface,
      connectedFaces,
      units.linearScaleToMeters,
      units.elevationScaleToMeters,
      pointIndex.worldById,
    )) {
      const pending: LandXmlTinSurface['faces'][] = [];
      for (let end = precisionFaces.length; end > 0; end -= MAX_LANDXML_SURFACE_COMPONENT_TRIANGLES) {
        pending.push(precisionFaces.slice(Math.max(0, end - MAX_LANDXML_SURFACE_COMPONENT_TRIANGLES), end));
      }
      while (pending.length > 0) {
        const currentFaces = pending.pop()!;
        const result = buildLandXmlSurfaceMesh(
          { ...surface, faces: currentFaces },
          firstExpressId + components.length,
          units.linearScaleToMeters,
          units.elevationScaleToMeters,
          undefined,
          pointIndex,
        );
        degenerateFaces += result.degenerateFaces;
        if (result.mesh && result.bounds) {
          components.push(...fragmentLandXmlGeometryComponent({
            mesh: result.mesh, bounds: result.bounds, frameGroup: surface.sourceId,
            surfaceName: surface.name, surfaceSourceId: surface.sourceId, pipeSourceId: null,
            renderedFaceSourceIds: result.renderedFaces.map((face) => faceSourceId.get(face)).filter((id): id is string => id !== undefined),
          }));
        }
        if (result.unrenderedFaces.length === 0) continue;
        if (result.unrenderedFaces.length < currentFaces.length) {
          pending.push(result.unrenderedFaces);
        } else if (currentFaces.length > 1) {
          const middle = Math.ceil(currentFaces.length / 2);
          pending.push(currentFaces.slice(0, middle), currentFaces.slice(middle));
        } else {
          unrepresentableFaces++;
        }
      }
    }
  }
  return { components, droppedDegenerateFaces: degenerateFaces, droppedPrecisionFaces: unrepresentableFaces };
}

/** Adapt Rust-parsed LandXML 1.2 TIN semantics into the viewer's mesh payload. */
export function parseLandXmlGeometry(
  parsed: LandXmlTinDocument,
  preflight?: LandXmlGeometryPreflight,
): LandXmlGeometryPayload {
  const warnings = [...parsed.warnings, ...pipeRefusalWarnings(parsed)];
  const renderableSurfaces = parsed.surfaces.filter((surface) => (
    surface.renderState === 'rendered' && surface.faceVisibility.some(Boolean)
  ));
  if (renderableSurfaces.length > 0 && parsed.units === null) {
    throw new Error('LandXML has renderable TIN topology but no Units declaration');
  }
  if (renderableSurfaces.length === 0 && !parsed.pipeNetworks) {
    return {
      geometryResult: {
        meshes: [], totalVertices: 0, totalTriangles: 0,
        coordinateInfo: sourceCoordinateInfo(parsed),
      },
      schemaVersion: 'IFC4',
      warnings,
      surfaceNames: [],
      semanticDocument: { ...parsed, rendering: { meshProvenance: [], surfaceCounts: parsed.surfaces.map((surface) => ({
        surfaceSourceId: surface.sourceId,
        sourcePoints: surface.points.length,
        sourceFaces: surface.faces.length,
        hiddenFaces: surface.hiddenFaceCount,
        renderedFaces: 0,
        droppedDegenerateFaces: 0,
        droppedPrecisionFaces: 0,
        droppedReframeFaces: 0,
      })) } },
    };
  }
  const components: LandXmlGeometryComponent[] = [];
  const droppedBySurface = new Map<string, { degenerate: number; precision: number }>();
  for (const surface of renderableSurfaces) {
    const built = buildLandXmlSurfaceComponents(surface, parsed.units!, components.length + 1);
    components.push(...built.components);
    if (built.droppedDegenerateFaces > 0) {
      warnings.push(`Skipped ${built.droppedDegenerateFaces} degenerate face(s) in surface "${surface.name}"`);
    }
    if (built.droppedPrecisionFaces > 0) {
      warnings.push(`Skipped ${built.droppedPrecisionFaces} face(s) in surface "${surface.name}" because their coordinate span exceeds render precision`);
    }
    if (built.components.length === 0) {
      warnings.push(`Skipped surface "${surface.name}" because it has no non-degenerate faces`);
    }
    droppedBySurface.set(surface.sourceId, { degenerate: built.droppedDegenerateFaces, precision: built.droppedPrecisionFaces });
  }
  const pipeGeometry = buildLandXmlPipeComponents(parsed.pipeNetworks ?? null, components.length + 1);
  warnings.push(...pipeGeometry.warnings);
  for (const pipe of pipeGeometry.components) {
    components.push(...fragmentLandXmlGeometryComponent({
      ...pipe, surfaceName: pipe.name, surfaceSourceId: null, pipeSourceId: pipe.sourceId, renderedFaceSourceIds: [],
    }));
  }
  // When no external preflight was supplied, measure the exact same envelope
  // directly from the single built component list rather than building twice.
  const placementPreflight = preflight ?? measureLandXmlPreflight(components);
  if (components.length !== placementPreflight.componentCount) {
    throw new Error('LandXML second pass did not reproduce its preflight component envelope');
  }
  if (components.length === 0) {
    return {
      geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: sourceCoordinateInfo(parsed) },
      schemaVersion: 'IFC4', warnings, surfaceNames: [],
      semanticDocument: { ...parsed, rendering: { meshProvenance: [], surfaceCounts: parsed.surfaces.map((surface) => ({ surfaceSourceId: surface.sourceId, sourcePoints: surface.points.length, sourceFaces: surface.faces.length, hiddenFaces: surface.hiddenFaceCount, renderedFaces: 0, droppedDegenerateFaces: 0, droppedPrecisionFaces: 0, droppedReframeFaces: 0 })) } },
    };
  }

  const { components: placed, dropped: reframeDropped, geometry: geometryResult } = placeAndAssignLandXmlComponents(
    components,
    warnings,
    placementPreflight.frame ?? undefined,
  );
  const surfaceNames = [...new Set(placed.map((component) => component.surfaceName))];
  const renderedFacesBySurface = new Map<string, number>();
  for (const component of placed) {
    if (component.surfaceSourceId !== null) {
      renderedFacesBySurface.set(
        component.surfaceSourceId,
        (renderedFacesBySurface.get(component.surfaceSourceId) ?? 0) + component.renderedFaceSourceIds.length,
      );
    }
  }
  const droppedReframeBySurface = new Map<string, number>();
  for (const component of reframeDropped) {
    if (component.surfaceSourceId !== null) {
      droppedReframeBySurface.set(
        component.surfaceSourceId,
        (droppedReframeBySurface.get(component.surfaceSourceId) ?? 0) + component.renderedFaceSourceIds.length,
      );
    }
  }
  return {
    geometryResult,
    schemaVersion: 'IFC4',
    warnings,
    surfaceNames,
    semanticDocument: {
      ...parsed,
      rendering: {
        meshProvenance: placed.map((component) => ({ meshExpressId: component.mesh.expressId, surfaceSourceId: component.surfaceSourceId ?? '', renderedFaceSourceIds: component.renderedFaceSourceIds, ...(component.pipeSourceId ? { pipeSourceId: component.pipeSourceId } : {}) })),
        surfaceCounts: parsed.surfaces.map((surface) => {
          const renderedFaces = renderedFacesBySurface.get(surface.sourceId) ?? 0;
          const droppedReframeFaces = droppedReframeBySurface.get(surface.sourceId) ?? 0;
          const dropped = droppedBySurface.get(surface.sourceId) ?? { degenerate: 0, precision: 0 };
          return { surfaceSourceId: surface.sourceId, sourcePoints: surface.points.length, sourceFaces: surface.faces.length,
            hiddenFaces: surface.hiddenFaceCount, renderedFaces, droppedDegenerateFaces: dropped.degenerate,
            droppedPrecisionFaces: dropped.precision, droppedReframeFaces };
        }),
      },
    },
  };
}
