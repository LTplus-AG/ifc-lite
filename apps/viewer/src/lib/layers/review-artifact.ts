/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import {
  addTopicToProject,
  addViewpointToTopic,
  createBCFProject,
  createBCFTopic,
  namesAuthor,
  writeBCF,
  type BCFBitmap,
  type BCFClippingPlane,
  type BCFColoring,
  type BCFComponent,
  type BCFComponents,
  type BCFLine,
  type BCFOrthogonalCamera,
  type BCFPerspectiveCamera,
  type BCFPoint,
  type BCFViewpoint,
  type BCFViewSetupHints,
  type BCFVisibility,
} from '@ifc-lite/bcf';
import type { RegistryReviewSummary } from './registry-client';
import { bcfExportFilename } from '@/lib/export/download';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const isFiniteNum = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isPositiveNum = (value: unknown): value is number => isFiniteNum(value) && value > 0;

function parseArray<T>(value: unknown, parseItem: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const out: T[] = [];
  for (let i = 0; i < value.length; i++) {
    const parsed = parseItem(value[i]);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function parseOptional<T>(value: unknown, parse: (input: unknown) => T | null): { ok: true; value: T | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  const parsed = parse(value);
  return parsed === null ? { ok: false } : { ok: true, value: parsed };
}

function parsePoint(value: unknown): BCFPoint | null {
  if (!isPlainRecord(value) || !isFiniteNum(value.x) || !isFiniteNum(value.y) || !isFiniteNum(value.z)) return null;
  return { x: value.x, y: value.y, z: value.z };
}

/** Vectors and optional aspect ratio shared by both BCF camera kinds. */
function parseCameraFrame(value: Record<string, unknown>): {
  cameraViewPoint: BCFPoint; cameraDirection: BCFPoint; cameraUpVector: BCFPoint; aspectRatio: number | undefined;
} | null {
  if (value.aspectRatio !== undefined && !isPositiveNum(value.aspectRatio)) return null;
  const cameraViewPoint = parsePoint(value.cameraViewPoint);
  const cameraDirection = parsePoint(value.cameraDirection);
  const cameraUpVector = parsePoint(value.cameraUpVector);
  if (!cameraViewPoint || !cameraDirection || !cameraUpVector) return null;
  return { cameraViewPoint, cameraDirection, cameraUpVector, aspectRatio: value.aspectRatio };
}

function parsePerspectiveCamera(value: unknown): BCFPerspectiveCamera | null {
  if (!isPlainRecord(value) || !isPositiveNum(value.fieldOfView) || value.fieldOfView >= 180) return null;
  const frame = parseCameraFrame(value);
  if (!frame) return null;
  const { cameraViewPoint, cameraDirection, cameraUpVector, aspectRatio } = frame;
  return {
    cameraViewPoint, cameraDirection, cameraUpVector, fieldOfView: value.fieldOfView,
    ...(aspectRatio !== undefined ? { aspectRatio } : {}),
  };
}

function parseOrthogonalCamera(value: unknown): BCFOrthogonalCamera | null {
  if (!isPlainRecord(value) || !isPositiveNum(value.viewToWorldScale)) return null;
  const frame = parseCameraFrame(value);
  if (!frame) return null;
  const { cameraViewPoint, cameraDirection, cameraUpVector, aspectRatio } = frame;
  return {
    cameraViewPoint, cameraDirection, cameraUpVector, viewToWorldScale: value.viewToWorldScale,
    ...(aspectRatio !== undefined ? { aspectRatio } : {}),
  };
}

function parseLine(value: unknown): BCFLine | null {
  if (!isPlainRecord(value)) return null;
  const startPoint = parsePoint(value.startPoint);
  const endPoint = parsePoint(value.endPoint);
  return startPoint && endPoint ? { startPoint, endPoint } : null;
}

function parseClippingPlane(value: unknown): BCFClippingPlane | null {
  if (!isPlainRecord(value)) return null;
  const location = parsePoint(value.location);
  const direction = parsePoint(value.direction);
  return location && direction ? { location, direction } : null;
}

function parseBitmap(value: unknown): BCFBitmap | null {
  if (!isPlainRecord(value) || (value.format !== 'PNG' && value.format !== 'JPG')
    || typeof value.reference !== 'string' || !isPositiveNum(value.height)) return null;
  const location = parsePoint(value.location);
  const normal = parsePoint(value.normal);
  const up = parsePoint(value.up);
  return location && normal && up ? { format: value.format, reference: value.reference, location, normal, up, height: value.height } : null;
}

function parseComponent(value: unknown): BCFComponent | null {
  if (!isPlainRecord(value)) return null;
  if (value.ifcGuid !== undefined && typeof value.ifcGuid !== 'string') return null;
  if (value.authoringToolId !== undefined && typeof value.authoringToolId !== 'string') return null;
  if (value.originatingSystem !== undefined && typeof value.originatingSystem !== 'string') return null;
  return {
    ...(value.ifcGuid !== undefined ? { ifcGuid: value.ifcGuid } : {}),
    ...(value.authoringToolId !== undefined ? { authoringToolId: value.authoringToolId } : {}),
    ...(value.originatingSystem !== undefined ? { originatingSystem: value.originatingSystem } : {}),
  };
}

function parseViewSetupHints(value: unknown): BCFViewSetupHints | null {
  if (!isPlainRecord(value)) return null;
  if (value.spacesVisible !== undefined && typeof value.spacesVisible !== 'boolean') return null;
  if (value.spaceBoundariesVisible !== undefined && typeof value.spaceBoundariesVisible !== 'boolean') return null;
  if (value.openingsVisible !== undefined && typeof value.openingsVisible !== 'boolean') return null;
  return {
    ...(value.spacesVisible !== undefined ? { spacesVisible: value.spacesVisible } : {}),
    ...(value.spaceBoundariesVisible !== undefined ? { spaceBoundariesVisible: value.spaceBoundariesVisible } : {}),
    ...(value.openingsVisible !== undefined ? { openingsVisible: value.openingsVisible } : {}),
  };
}

function parseVisibility(value: unknown): BCFVisibility | null {
  if (!isPlainRecord(value) || typeof value.defaultVisibility !== 'boolean') return null;
  const exceptions = parseOptional(value.exceptions, (arr) => parseArray(arr, parseComponent));
  const viewSetupHints = parseOptional(value.viewSetupHints, parseViewSetupHints);
  if (!exceptions.ok || !viewSetupHints.ok) return null;
  return {
    defaultVisibility: value.defaultVisibility,
    ...(exceptions.value !== undefined ? { exceptions: exceptions.value } : {}),
    ...(viewSetupHints.value !== undefined ? { viewSetupHints: viewSetupHints.value } : {}),
  };
}

function parseColoring(value: unknown): BCFColoring | null {
  if (!isPlainRecord(value) || typeof value.color !== 'string') return null;
  const components = parseArray(value.components, parseComponent);
  return components ? { color: value.color, components } : null;
}

function parseComponents(value: unknown): BCFComponents | null {
  if (!isPlainRecord(value)) return null;
  const selection = parseOptional(value.selection, (arr) => parseArray(arr, parseComponent));
  const visibility = parseOptional(value.visibility, parseVisibility);
  const coloring = parseOptional(value.coloring, (arr) => parseArray(arr, parseColoring));
  if (!selection.ok || !visibility.ok || !coloring.ok) return null;
  return {
    ...(selection.value !== undefined ? { selection: selection.value } : {}),
    ...(visibility.value !== undefined ? { visibility: visibility.value } : {}),
    ...(coloring.value !== undefined ? { coloring: coloring.value } : {}),
  };
}

function isByte(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255;
}

/** Decode `snapshotData` from an in-memory Uint8Array, byte array, or JSON-serialized Uint8Array (`{"0": b0, ...}`). */
function parseSnapshotData(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) {
    const out = new Uint8Array(value.length);
    for (let i = 0; i < value.length; i++) {
      if (!(i in value) || !isByte(value[i])) return null;
      out[i] = value[i];
    }
    return out;
  }
  if (!isPlainRecord(value)) return null;
  const keys = Object.keys(value);
  const out = new Uint8Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const key = String(i);
    if (!Object.hasOwn(value, key)) return null;
    const byte = value[key];
    if (!isByte(byte)) return null;
    out[i] = byte;
  }
  return out;
}

function parseRegistryViewpoint(value: unknown): BCFViewpoint | null {
  if (!isPlainRecord(value) || typeof value.guid !== 'string') return null;
  if (value.snapshot !== undefined && typeof value.snapshot !== 'string') return null;
  const snapshotData = parseOptional(value.snapshotData, parseSnapshotData);
  const perspectiveCamera = parseOptional(value.perspectiveCamera, parsePerspectiveCamera);
  const orthogonalCamera = parseOptional(value.orthogonalCamera, parseOrthogonalCamera);
  const lines = parseOptional(value.lines, (arr) => parseArray(arr, parseLine));
  const clippingPlanes = parseOptional(value.clippingPlanes, (arr) => parseArray(arr, parseClippingPlane));
  const bitmaps = parseOptional(value.bitmaps, (arr) => parseArray(arr, parseBitmap));
  const components = parseOptional(value.components, parseComponents);
  if (
    !snapshotData.ok || !perspectiveCamera.ok || !orthogonalCamera.ok
    || !lines.ok || !clippingPlanes.ok || !bitmaps.ok || !components.ok
  ) {
    return null;
  }
  return {
    guid: value.guid,
    ...(perspectiveCamera.value !== undefined ? { perspectiveCamera: perspectiveCamera.value } : {}),
    ...(orthogonalCamera.value !== undefined ? { orthogonalCamera: orthogonalCamera.value } : {}),
    ...(lines.value !== undefined ? { lines: lines.value } : {}),
    ...(clippingPlanes.value !== undefined ? { clippingPlanes: clippingPlanes.value } : {}),
    ...(bitmaps.value !== undefined ? { bitmaps: bitmaps.value } : {}),
    ...(value.snapshot !== undefined ? { snapshot: value.snapshot } : {}),
    ...(snapshotData.value !== undefined ? { snapshotData: snapshotData.value } : {}),
    ...(components.value !== undefined ? { components: components.value } : {}),
  };
}

/** The native Layers review ZIP writer, shared by the download button and host artifacts. */
export async function layerReviewArtifact(review: RegistryReviewSummary) {
  if (!review.topics?.length) throw new Error('The native layer review has no topics to export.');
  const project = createBCFProject({ name: `review-${review.id.slice(0, 8)}` });
  for (const item of review.topics) {
    const topic = createBCFTopic({ title: item.title, ...(item.description !== undefined ? { description: item.description } : {}), author: namesAuthor(item.author) ? item.author : 'anonymous' });
    topic.guid = item.guid; topic.creationDate = item.createdAt; addTopicToProject(project, topic);
    if (item.viewpoint != null) {
      const viewpoint = parseRegistryViewpoint(item.viewpoint);
      if (!viewpoint) throw new Error('Invalid viewpoint in native layer review topic.');
      addViewpointToTopic(topic, viewpoint);
    }
  }
  return { data: await writeBCF(project), filename: bcfExportFilename(`review-${review.id.slice(0, 8)}`) };
}
