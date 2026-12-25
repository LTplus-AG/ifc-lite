/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type {
  BCFBitmap, BCFBimSnippet, BCFClippingPlane, BCFColoring, BCFComment, BCFComponent, BCFComponents,
  BCFDocumentReference, BCFExtensions, BCFHeaderFile, BCFLine, BCFOrthogonalCamera, BCFPerspectiveCamera,
  BCFPoint, BCFProject, BCFTopic, BCFViewpoint, BCFViewSetupHints, BCFVisibility,
} from '@ifc-lite/bcf';

export const BCF_PROJECT_LIMIT = 32 * 1024 * 1024;
export type BcfProjectEncoding = { ok: true; data: string } | { ok: false; reason: 'too-large' | 'invalid' };

type Check = (value: unknown) => boolean;
type RecordValue = Record<string, unknown>;
type SavedViewpoint = Omit<BCFViewpoint, 'snapshotData'> & { snapshotData?: string };
type SavedTopic = Omit<BCFTopic, 'viewpoints'> & { viewpoints: SavedViewpoint[] };
type SavedProject = Omit<BCFProject, 'topics'> & { topics: SavedTopic[] };

const record = (v: unknown): v is RecordValue =>
  v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const plainRecord = (v: unknown): v is RecordValue => record(v) && !('toJSON' in v);
const text = (v: unknown): v is string => typeof v === 'string';
const guid = (v: unknown) => text(v) && v.length > 0;
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const boolean = (v: unknown) => typeof v === 'boolean';
const optional = (check: Check): Check => v => v === undefined || check(v);
const list = (check: Check): Check => v => Array.isArray(v) && v.every(check);
const strictList = (check: Check): Check => v => Array.isArray(v) && !('toJSON' in v) && v.every(check);
function shape<T>(fields: { [K in keyof T]-?: Check }) {
  const checks = Object.entries<Check>(fields);
  return (v: unknown): v is T => record(v) && checks.every(([key, check]) => check(Object.hasOwn(v, key) ? v[key] : undefined));
}
function strictShape<T>(fields: { [K in keyof T]-?: Check }) {
  const checks = Object.entries<Check>(fields);
  const allowed = new Set(checks.map(([key]) => key));
  return (v: unknown): v is T => {
    if (!plainRecord(v)) return false;
    for (const key of Object.keys(v)) {
      if (!allowed.has(key)) return false;
    }
    return checks.every(([key, check]) => {
      const has = Object.hasOwn(v, key);
      if (has && !Object.prototype.propertyIsEnumerable.call(v, key)) return false;
      return check(has ? v[key] : undefined);
    });
  };
}

const optionalText = optional(text);
const base64 = (v: unknown) => text(v) && v.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(v);
const isUint8Array = (v: unknown): v is Uint8Array => v instanceof Uint8Array;

function buildSchema(strict: boolean) {
  const arr = strict ? strictList : list;
  const obj = <T>(fields: { [K in keyof T]-?: Check }) =>
    strict ? strictShape<T>(fields) : shape<T>(fields);
  const optionalTexts = optional(arr(text));
  const extensions = obj<BCFExtensions>({
    topicTypes: optionalTexts, topicStatuses: optionalTexts, priorities: optionalTexts,
    topicLabels: optionalTexts, users: optionalTexts, stages: optionalTexts,
  });
  const point = obj<BCFPoint>({ x: number, y: number, z: number });
  const camera = { cameraViewPoint: point, cameraDirection: point, cameraUpVector: point, aspectRatio: optional(number) };
  const perspective = obj<BCFPerspectiveCamera>({ ...camera, fieldOfView: number });
  const orthogonal = obj<BCFOrthogonalCamera>({ ...camera, viewToWorldScale: number });
  const component = obj<BCFComponent>({ ifcGuid: optionalText, authoringToolId: optionalText, originatingSystem: optionalText });
  const viewHints = obj<BCFViewSetupHints>({
    spacesVisible: optional(boolean), spaceBoundariesVisible: optional(boolean), openingsVisible: optional(boolean),
  });
  const visibility = obj<BCFVisibility>({
    defaultVisibility: boolean, exceptions: optional(arr(component)), viewSetupHints: optional(viewHints),
  });
  const coloring = obj<BCFColoring>({ color: text, components: arr(component) });
  const components = obj<BCFComponents>({
    selection: optional(arr(component)), visibility: optional(visibility), coloring: optional(arr(coloring)),
  });
  const line = obj<BCFLine>({ startPoint: point, endPoint: point });
  const plane = obj<BCFClippingPlane>({ location: point, direction: point });
  const bitmap = obj<BCFBitmap>({
    format: v => v === 'PNG' || v === 'JPG', reference: text, location: point, normal: point, up: point, height: number,
  });
  const viewpoint = obj<SavedViewpoint>({
    guid, perspectiveCamera: optional(perspective), orthogonalCamera: optional(orthogonal), lines: optional(arr(line)),
    clippingPlanes: optional(arr(plane)), bitmaps: optional(arr(bitmap)), snapshot: optionalText,
    snapshotData: optional(strict ? isUint8Array : base64), components: optional(components),
  });
  const comment = obj<BCFComment>({
    guid, date: optionalText, author: optionalText, comment: text, viewpointGuid: optionalText,
    modifiedDate: optionalText, modifiedAuthor: optionalText,
  });
  const header = obj<BCFHeaderFile>({
    ifcProject: optionalText, ifcSpatialStructureElement: optionalText, isExternal: optional(boolean),
    filename: optionalText, date: optionalText, reference: optionalText,
  });
  const snippet = obj<BCFBimSnippet>({ snippetType: text, isExternal: boolean, reference: text, referenceSchema: optionalText });
  const documentReference = obj<BCFDocumentReference>({
    guid: optionalText, isExternal: optional(boolean), referencedDocument: optionalText,
    documentGuid: optionalText, url: optionalText, description: optionalText,
  });
  const topic = obj<SavedTopic>({
    guid, serverAssignedId: optionalText, title: text, description: optionalText, topicType: optionalText, topicStatus: optionalText, priority: optionalText,
    index: optional(number), creationDate: optionalText, creationAuthor: optionalText, modifiedDate: optionalText,
    modifiedAuthor: optionalText, dueDate: optionalText, assignedTo: optionalText, stage: optionalText, labels: optionalTexts,
    bimSnippet: optional(snippet), documentReferences: optional(arr(documentReference)), relatedTopics: optionalTexts,
    comments: arr(comment), viewpoints: arr(viewpoint), header: optional(arr(header)),
  });
  const project = obj<SavedProject>({
    version: v => v === '2.1' || v === '3.0', projectId: optionalText, name: optionalText,
    extensions: optional(extensions), topics: strict ? (v => v instanceof Map) : arr(topic),
  });
  return { topic, project };
}

const parsedSchema = buildSchema(false);
const inMemorySchema = buildSchema(true);

function parseProject(data: string): SavedProject | null {
  const value: unknown = JSON.parse(data);
  if (!record(value) || value.version !== 1 || !parsedSchema.project(value.project)) return null;
  const saved = value.project;
  if (new Set(saved.topics.map(item => item.guid)).size !== saved.topics.length) return null;
  return saved;
}

export function decodeBcfProject(data: unknown): BCFProject | null {
  try {
    if (!text(data) || data.length > BCF_PROJECT_LIMIT || new Blob([data]).size > BCF_PROJECT_LIMIT) return null;
    const saved = parseProject(data);
    if (!saved) return null;
    const topics = new Map<string, BCFTopic>();
    for (const item of saved.topics) {
      topics.set(item.guid, { ...item, viewpoints: item.viewpoints.map(({ snapshotData, ...view }) => ({
        ...view, ...(snapshotData === undefined ? {} : { snapshotData: Uint8Array.from(atob(snapshotData), c => c.charCodeAt(0)) }),
      })) });
    }
    return { ...saved, topics };
  } catch (error) {
    console.warn('[BCF autosave] Project could not be decoded', error);
    return null;
  }
}

// Snapshots are immutable Uint8Array instances across the viewer and @ifc-lite/bcf
// (edits replace the viewpoint or delete snapshotData, never mutate bytes in place).
// Keying by object identity keeps the base64 copy alive only while the snapshot is.
const encodedSnapshots = new WeakMap<Uint8Array, string>();
const BASE64_CHUNK_BYTES = 24_576; // multiple of 3 so only the last chunk pads

function encodeWithNodeBuffer(bytes: Uint8Array): string | null {
  const ctor: unknown = Reflect.get(globalThis, 'Buffer');
  if (typeof ctor !== 'function') return null;
  const fromFn: unknown = Reflect.get(ctor, 'from');
  if (typeof fromFn !== 'function') return null;
  const view: unknown = Reflect.apply(fromFn, ctor, [bytes.buffer, bytes.byteOffset, bytes.byteLength]);
  if (typeof view !== 'object' || view === null) return null;
  const toStringFn: unknown = Reflect.get(view, 'toString');
  if (typeof toStringFn !== 'function') return null;
  const encoded: unknown = Reflect.apply(toStringFn, view, ['base64']);
  return typeof encoded === 'string' ? encoded : null;
}

function encodeBytesRaw(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  const nativeToBase64: unknown = Reflect.get(bytes, 'toBase64');
  if (typeof nativeToBase64 === 'function') {
    const encoded: unknown = Reflect.apply(nativeToBase64, bytes, []);
    if (typeof encoded === 'string') return encoded;
  }
  const fromNode = encodeWithNodeBuffer(bytes);
  if (fromNode !== null) return fromNode;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_BYTES) {
    const chunk = bytes.subarray(i, i + BASE64_CHUNK_BYTES);
    parts.push(btoa(String(Reflect.apply(String.fromCharCode, null, chunk))));
  }
  return parts.join('');
}

function encodeBytes(bytes: Uint8Array): string {
  const cached = encodedSnapshots.get(bytes);
  if (cached !== undefined) return cached;
  const encoded = encodeBytesRaw(bytes);
  encodedSnapshots.set(bytes, encoded);
  return encoded;
}

/**
 * When every node in `value` is a plain schema-valid object with no `toJSON`
 * hooks or extra keys, build the serializable `SavedProject` directly. Because
 * `encodeBytes` always emits canonical RFC 4648 base64 and `value.topics` keys
 * are unique and matched to `item.guid`, the resulting JSON string is guaranteed
 * to pass `parseProject`, so we can skip re-parsing and re-regexing it.
 */
function tryBuildVerifiedSavedProject(value: BCFProject, count: (length: number) => void): SavedProject | null {
  if (!inMemorySchema.project(value)) return null;
  const savedTopics: SavedTopic[] = [];
  for (const item of value.topics.values()) {
    if (!inMemorySchema.topic(item)) return null;
    count(item.title.length + (item.description?.length ?? 0));
    for (const c of item.comments) count(c.comment.length);
    let hasBinarySnapshot = false;
    for (const vp of item.viewpoints) {
      if (vp.snapshot) count(vp.snapshot.length);
      if (vp.snapshotData !== undefined) {
        count(Math.ceil(vp.snapshotData.length / 3) * 4);
        hasBinarySnapshot = true;
      }
    }
    if (!hasBinarySnapshot) {
      savedTopics.push(item as SavedTopic);
      continue;
    }
    const savedViewpoints: SavedViewpoint[] = item.viewpoints.map(vp => (
      vp.snapshotData === undefined ? vp as SavedViewpoint : { ...vp, snapshotData: encodeBytes(vp.snapshotData) }
    ));
    savedTopics.push({ ...item, viewpoints: savedViewpoints });
  }
  return { ...value, topics: savedTopics };
}

function exceedsUtf8Limit(data: string): boolean {
  if (data.length > BCF_PROJECT_LIMIT) return true;
  if (data.length * 3 <= BCF_PROJECT_LIMIT) return false;
  return new Blob([data]).size > BCF_PROJECT_LIMIT;
}

export function encodeBcfProject(value: BCFProject): BcfProjectEncoding {
  let measured = 0;
  const tooLarge = new Error('BCF project exceeds the size limit');
  const count = (length: number) => {
    measured += length;
    if (measured > BCF_PROJECT_LIMIT) throw tooLarge;
  };
  try {
    for (const [id, item] of value.topics) if (id !== item.guid) return { ok: false, reason: 'invalid' };
    const verified = tryBuildVerifiedSavedProject(value, count);
    if (verified) {
      const data = JSON.stringify({ version: 1, project: verified });
      return exceedsUtf8Limit(data) ? { ok: false, reason: 'too-large' } : { ok: true, data };
    }
    measured = 0;
    const data = JSON.stringify({ version: 1, project: { ...value, topics: [...value.topics.values()] } }, function (this: unknown, key, field: unknown) {
      // Bound work before allocating the full JSON string or expanding binary snapshots.
      count(Array.isArray(this) ? 1 : key.length + 1);
      if (field instanceof Uint8Array) {
        count(Math.ceil(field.length / 3) * 4);
        return encodeBytes(field);
      }
      if (text(field)) count(field.length);
      return field;
    });
    if (exceedsUtf8Limit(data)) return { ok: false, reason: 'too-large' };
    return parseProject(data) ? { ok: true, data } : { ok: false, reason: 'invalid' };
  } catch (error) {
    if (error === tooLarge) return { ok: false, reason: 'too-large' };
    console.warn('[BCF autosave] Project could not be encoded', error);
    return { ok: false, reason: 'invalid' };
  }
}
