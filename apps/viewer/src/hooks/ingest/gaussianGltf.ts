// SPDX-License-Identifier: MPL-2.0
import { multiply4 } from './copc/copcLodCamera.js';

/**
 * Gaussian splats in binary glTF with the ratified `KHR_gaussian_splatting`
 * extension (uncompressed). `probeGltfSplat` reads only the GLB header and JSON
 * chunk and resolves the one splat primitive to absolute file byte ranges; both
 * admission (main thread) and the decode worker use it. `readGltfSplatRows` then
 * range-reads rows and maps them onto the PLY-named channels of `GaussianDecoded`:
 * linear scale -> log, linear opacity -> logit, glTF XYZW quaternion -> rot_0 = w,
 * SH_DEGREE_l_COEF_n -> f_dc / channel-major f_rest. The instancing node's global
 * transform is returned as `sourceTransform` for placement, never baked into rows.
 *
 * Policy: a GLB whose only primitives carry the extension is a capture whether or
 * not the extension is in `extensionsRequired`; this viewer supports it, so the
 * base spec's point-cloud fallback does not apply (a disabled build refuses it like
 * any capture). A GLB that also has mesh primitives stays a mesh model, as before
 * splat import. Phase 1 refuses, with a reason: SPZ compression, a
 * `lin_rec709_display` colour space, more than one splat primitive or instance,
 * buffers outside the GLB BIN chunk, sparse accessors, indexed or morphed
 * primitives, and malformed shapes (non-array lists, a node reached twice). An
 * unknown kernel falls back to ellipse, as the spec says. Only the splat node's
 * ancestor chain is evaluated for its transform; there a matrix wins over TRS, as
 * common loaders do.
 */

export const KHR_GAUSSIAN_SPLATTING = 'KHR_gaussian_splatting';
const PREFIX = `${KHR_GAUSSIAN_SPLATTING}:`;
const SPZ = 'KHR_gaussian_splatting_compression_spz';
const SUPPORTED_REQUIRED = new Set([KHR_GAUSSIAN_SPLATTING, 'KHR_mesh_quantization']);
/** A larger JSON chunk is left to the generic GLB loader. */
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const GLB_JSON = 0x4e4f534a;
const GLB_BIN = 0x004e4942;
const FLOAT = 5126, BYTE = 5120, UNSIGNED_BYTE = 5121, SHORT = 5122, UNSIGNED_SHORT = 5123;
const COMPONENT_BYTES: Readonly<Record<number, number>> = { [BYTE]: 1, [UNSIGNED_BYTE]: 1, [SHORT]: 2, [UNSIGNED_SHORT]: 2, [FLOAT]: 4 };
const TYPE_SIZE: Readonly<Record<string, number>> = { SCALAR: 1, VEC3: 3, VEC4: 4 };
/** Scales below this, including 0 (legal, common when quantized) and collapsed trained splats, are raised to
 * it: a flat splat whose f32 variance (1e-20) is a normal float, and stays one under placement scales down to
 * ~1e-9 (the renderer refuses it below ~3.7e-13, where the placed variance rounds to 0).
 * Scales at or above it are kept as they are. */
const MIN_SCALE = 1e-10;
/** Same opacity clamp as the PLY path (`gaussianMaterialize`): finite logits at exactly 0 and 1. */
const OPACITY_EPSILON = 1e-6;

/** One accessor resolved against the file. */
export interface GltfSplatAccessor {
  /** Absolute file offset of element 0; undefined for an accessor without a bufferView (all zeros). */
  readonly offset?: number;
  readonly stride: number;
  readonly componentType: number;
  readonly normalized: boolean;
  readonly size: number;
}

export interface GltfSplatLayout {
  readonly count: number;
  /** Highest complete SH degree; may exceed the launch limit (admission reports the breach). */
  readonly shDegree: number;
  readonly position: GltfSplatAccessor;
  readonly rotation: GltfSplatAccessor;
  readonly scale: GltfSplatAccessor;
  readonly opacity: GltfSplatAccessor;
  /** SH bases in standard order (l * l + l + m); index 0 is the DC term. */
  readonly sh: readonly GltfSplatAccessor[];
  /** Column-major global transform of the node instancing the primitive (glTF frame, Y-up). */
  readonly sourceTransform: readonly number[];
}

export type GltfSplatProbe =
  | { kind: 'none' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'splat'; layout: GltfSplatLayout };

export function isGlbHead(head: ArrayBuffer | Uint8Array): boolean {
  const bytes = head instanceof Uint8Array ? head : new Uint8Array(head);
  return bytes.length >= 4 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const isIndex = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function containsAscii(bytes: Uint8Array, needle: string): boolean {
  const first = needle.charCodeAt(0);
  for (let at = bytes.indexOf(first); at >= 0 && at + needle.length <= bytes.length; at = bytes.indexOf(first, at + 1)) {
    let i = 1;
    while (i < needle.length && bytes[at + i] === needle.charCodeAt(i)) i++;
    if (i === needle.length) return true;
  }
  return false;
}

/** A `\u0040`-`\u007f` escape: the only escapes that can spell a letter or `_` of the extension name. */
function hasNameEscape(bytes: Uint8Array): boolean {
  for (let at = bytes.indexOf(0x5c); at >= 0; at = bytes.indexOf(0x5c, at + 1)) {
    if (bytes[at + 1] === 0x75 && bytes[at + 2] === 0x30 && bytes[at + 3] === 0x30 && bytes[at + 4] >= 0x34 && bytes[at + 4] <= 0x37) return true;
  }
  return false;
}

class GltfSplatError extends Error {}
function refuse(reason: string): never { throw new GltfSplatError(`glTF Gaussian splats: ${reason}`); }
/** A glTF list of a splat file: missing (or null, as common loaders treat it) is empty; any other non-array is refused. */
function array(value: unknown, what: string): unknown[] {
  if (value != null && !Array.isArray(value)) refuse(`the ${what} list is malformed.`);
  return list(value);
}

/** GLB header and JSON chunk only; `none` when the file is not a splat glTF this module should claim. */
export async function probeGltfSplat(file: Blob): Promise<GltfSplatProbe> {
  const header = new DataView(await file.slice(0, 20).arrayBuffer());
  if (header.byteLength < 20 || !isGlbHead(new Uint8Array(header.buffer, 0, 4))) return { kind: 'none' };
  const jsonLength = header.getUint32(12, true);
  // Malformed or oversized containers stay with the generic GLB loader, which reports them.
  if (header.getUint32(4, true) !== 2 || header.getUint32(16, true) !== GLB_JSON
    || jsonLength > MAX_JSON_BYTES || 20 + jsonLength > file.size) return { kind: 'none' };
  const bytes = new Uint8Array(await file.slice(20, 20 + jsonLength).arrayBuffer());
  // Most GLBs are meshes: find the extension name in the bytes before building a string. JSON may
  // spell it with \u escapes, so an escape that could spell it (\u0040-\u007f) goes on to the parse.
  if (!containsAscii(bytes, KHR_GAUSSIAN_SPLATTING) && !hasNameEscape(bytes)) return { kind: 'none' };
  let json: unknown;
  try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch (error) {
    console.warn('[gaussian] GLB JSON chunk is not valid JSON; left to the GLB loader, which reports it.', error);
    return { kind: 'none' };
  }
  if (!isObject(json)) return { kind: 'none' };
  // Claiming stays lenient: a file without a recognisable splat primitive goes to the generic GLB loader,
  // which reports its own defects. Admission of a claimed file is strict (`array()` below).
  const splats: Array<{ mesh: number; primitive: Json }> = [];
  let meshPrimitives = 0;
  list(json.meshes).forEach((mesh, index) => {
    for (const primitive of list(isObject(mesh) ? mesh.primitives : undefined)) {
      if (isObject(primitive) && isObject(primitive.extensions) && KHR_GAUSSIAN_SPLATTING in primitive.extensions) splats.push({ mesh: index, primitive });
      else meshPrimitives++;
    }
  });
  // A mesh model with splat primitives opened as a mesh model before splat import; it still does.
  if (splats.length === 0 || meshPrimitives > 0) return { kind: 'none' };
  try {
    const declared = header.getUint32(8, true);
    if (declared > file.size) refuse(`the GLB header declares ${declared} bytes but the file has ${file.size}.`);
    const bin = await binChunk(file, 20 + jsonLength, declared);
    return { kind: 'splat', layout: resolveLayout(json, splats, bin) };
  } catch (error) {
    if (error instanceof GltfSplatError) return { kind: 'invalid', reason: error.message };
    throw error;
  }
}

async function binChunk(file: Blob, at: number, end: number): Promise<{ start: number; length: number } | undefined> {
  if (at + 8 > end) return undefined;
  const view = new DataView(await file.slice(at, at + 8).arrayBuffer());
  if (view.byteLength < 8 || view.getUint32(4, true) !== GLB_BIN) return undefined;
  const length = view.getUint32(0, true);
  if (at + 8 + length > end) refuse('the BIN chunk extends past the file.');
  return { start: at + 8, length };
}

function resolveLayout(json: Json, splats: Array<{ mesh: number; primitive: Json }>,
  bin: { start: number; length: number } | undefined): GltfSplatLayout {
  const unsupported = array(json.extensionsRequired, 'extensionsRequired').find(name => typeof name !== 'string' || !SUPPORTED_REQUIRED.has(name));
  if (unsupported !== undefined) refuse(`the file requires the unsupported extension ${String(unsupported)}.`);
  if (splats.length > 1) refuse(`the file has ${splats.length} splat primitives; one is supported.`);
  const { mesh, primitive } = splats[0];
  const extension = (primitive.extensions as Json)[KHR_GAUSSIAN_SPLATTING];
  const ext = isObject(extension) ? extension : refuse('the extension object is malformed.');
  if (isObject(ext.extensions) && SPZ in ext.extensions) refuse(`SPZ compression (${SPZ}) is not supported.`);
  if ((primitive.mode ?? 4) !== 0) refuse('the primitive mode must be POINTS (0).');
  // The spec: renderers that do not recognize a kernel fall back to ellipse (a required one is refused above).
  if (typeof ext.kernel !== 'string') refuse('the required kernel property is missing.');
  if (ext.colorSpace !== 'srgb_rec709_display') {
    refuse(`colorSpace ${JSON.stringify(ext.colorSpace)} is not supported (srgb_rec709_display only).`);
  }
  if ((ext.projection ?? 'perspective') !== 'perspective') refuse(`projection ${JSON.stringify(ext.projection)} is not supported.`);
  if ((ext.sortingMethod ?? 'cameraDistance') !== 'cameraDistance') refuse(`sortingMethod ${JSON.stringify(ext.sortingMethod)} is not supported.`);
  if (primitive.indices !== undefined) refuse('indexed splat primitives are not supported.');
  if (primitive.targets !== undefined) refuse('morph targets are not supported.');
  const attributes = isObject(primitive.attributes) ? primitive.attributes : refuse('the primitive has no attributes.');
  const shDegree = shDegreeOf(attributes);
  const position = accessor(json, bin, attributes, 'POSITION', 'VEC3', { [FLOAT]: false, [BYTE]: 'any', [UNSIGNED_BYTE]: 'any', [SHORT]: 'any', [UNSIGNED_SHORT]: 'any' });
  const count = position.count;
  const take = (semantic: string, type: string, components: ComponentRule) => {
    const resolved = accessor(json, bin, attributes, semantic, type, components);
    if (resolved.count !== count) refuse(`${semantic} has ${resolved.count} elements, POSITION has ${count}.`);
    return resolved.layout;
  };
  const rotation = take(`${PREFIX}ROTATION`, 'VEC4', { [FLOAT]: false, [BYTE]: true, [SHORT]: true });
  const scale = take(`${PREFIX}SCALE`, 'VEC3', { [FLOAT]: false, [UNSIGNED_BYTE]: 'any', [UNSIGNED_SHORT]: 'any' });
  const opacity = take(`${PREFIX}OPACITY`, 'SCALAR', { [FLOAT]: false, [UNSIGNED_BYTE]: true, [UNSIGNED_SHORT]: true });
  const sh: GltfSplatAccessor[] = [];
  for (let l = 0; l <= shDegree; l++) for (let n = 0; n <= 2 * l; n++) {
    sh.push(take(`${PREFIX}SH_DEGREE_${l}_COEF_${n}`, 'VEC3', { [FLOAT]: false }));
  }
  return { count, shDegree, position: position.layout, rotation, scale, opacity, sh, sourceTransform: instanceTransform(json, mesh) };
}

/** Every coefficient of every degree up to the highest one present, or a refusal. */
function shDegreeOf(attributes: Json): number {
  const present = new Set<string>();
  let degree = -1;
  for (const name of Object.keys(attributes)) {
    if (!name.startsWith(PREFIX)) continue;
    const suffix = name.slice(PREFIX.length);
    if (suffix === 'ROTATION' || suffix === 'SCALE' || suffix === 'OPACITY') continue;
    const match = /^SH_DEGREE_(\d)_COEF_(\d+)$/.exec(suffix);
    if (!match || Number(match[2]) > 2 * Number(match[1])) refuse(`unknown attribute ${name}.`);
    present.add(suffix);
    degree = Math.max(degree, Number(match[1]));
  }
  if (!present.has('SH_DEGREE_0_COEF_0')) refuse('the SH_DEGREE_0_COEF_0 attribute is missing.');
  for (let l = 0; l <= degree; l++) for (let n = 0; n <= 2 * l; n++) {
    if (!present.has(`SH_DEGREE_${l}_COEF_${n}`)) refuse(`spherical harmonics degree ${l} is incomplete (SH_DEGREE_${l}_COEF_${n} is missing).`);
  }
  return degree;
}

/** Allowed component types: `false` must not be normalized, `true` must be, `'any'` either. */
type ComponentRule = Partial<Record<number, boolean | 'any'>>;

function accessor(json: Json, bin: { start: number; length: number } | undefined, attributes: Json, semantic: string,
  type: string, components: ComponentRule): { count: number; layout: GltfSplatAccessor } {
  const index = attributes[semantic];
  if (index === undefined) refuse(`the ${semantic} attribute is missing.`);
  const acc = isIndex(index) ? array(json.accessors, 'accessors')[index] : undefined;
  if (!isObject(acc)) refuse(`${semantic} names a missing accessor.`);
  const { count, componentType, normalized = false, sparse, bufferView, byteOffset = 0 } = acc;
  if (!isIndex(count) || count < 1) refuse(`${semantic} has an invalid count.`);
  if (sparse !== undefined) refuse(`${semantic} is a sparse accessor (not supported).`);
  if (acc.type !== type) refuse(`${semantic} must be ${type}, not ${String(acc.type)}.`);
  const rule = typeof componentType === 'number' ? components[componentType] : undefined;
  if (typeof componentType !== 'number' || rule === undefined || typeof normalized !== 'boolean' || (rule !== 'any' && rule !== normalized)) {
    refuse(`${semantic} has an unsupported component type ${String(componentType)}${normalized ? ' (normalized)' : ''}.`);
  }
  const size = TYPE_SIZE[type];
  const element = size * COMPONENT_BYTES[componentType];
  const base = { componentType, normalized, size };
  if (bufferView === undefined) return { count, layout: { ...base, stride: element } };
  const view = isIndex(bufferView) ? array(json.bufferViews, 'bufferViews')[bufferView] : undefined;
  if (!isIndex(bufferView) || !isObject(view)) refuse(`${semantic} names a missing bufferView.`);
  const { buffer, byteOffset: viewOffset = 0, byteLength, byteStride = element } = view;
  const store = isIndex(buffer) ? array(json.buffers, 'buffers')[buffer] : undefined;
  if (buffer !== 0 || !isObject(store) || store.uri !== undefined || !bin) refuse('only buffers stored in the GLB BIN chunk are supported.');
  if (!isIndex(viewOffset) || !isIndex(byteLength) || !isIndex(byteOffset) || viewOffset + byteLength > bin.length) {
    refuse(`the bufferView of ${semantic} lies outside the BIN chunk.`);
  }
  if (!isIndex(byteStride) || byteStride < element) refuse(`the bufferView of ${semantic} has an invalid byteStride.`);
  if (byteOffset + (count - 1) * byteStride + element > byteLength) refuse(`${semantic} extends past its bufferView.`);
  return { count, layout: { ...base, stride: byteStride, offset: bin.start + viewOffset + byteOffset } };
}

function localMatrix(node: Json): number[] {
  const finite = (value: unknown, length: number): value is number[] =>
    Array.isArray(value) && value.length === length && value.every(Number.isFinite);
  // In the node hierarchy null is treated as absent, as for the scene and child lists.
  if (node.matrix != null) return finite(node.matrix, 16) ? [...node.matrix] : refuse('a node matrix is malformed.');
  const [tx, ty, tz] = node.translation == null ? [0, 0, 0] : finite(node.translation, 3) ? node.translation : refuse('a node translation is malformed.');
  const [x, y, z, w] = node.rotation == null ? [0, 0, 0, 1] : finite(node.rotation, 4) ? node.rotation : refuse('a node rotation is malformed.');
  const [sx, sy, sz] = node.scale == null ? [1, 1, 1] : finite(node.scale, 3) ? node.scale : refuse('a node scale is malformed.');
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

/** Global transform of the one node of the default scene that instances `mesh`. */
function instanceTransform(json: Json, mesh: number): number[] {
  if (json.scene != null && !isIndex(json.scene)) refuse('the scene index is malformed.');
  const scenes = array(json.scenes, 'scenes');
  const at = json.scene ?? 0;
  const scene = scenes[at];
  if (!isObject(scene)) {
    refuse(at < scenes.length ? `the scene at index ${at} is malformed.` : json.scene != null ? `the scene index ${at} names a missing scene.` : 'the file has no scene.');
  }
  const nodes = array(json.nodes, 'nodes');
  // Entries link to their parent; a transform is composed only for the splat node's ancestor chain, so an
  // unrelated node (a camera, an empty) with an odd transform cannot refuse the capture.
  type Entry = { node: Json; parent?: Entry };
  const found: Entry[] = [];
  // glTF nodes have at most one parent: a node reached twice (including a cycle) is invalid, and
  // refusing it bounds the walk to one visit per node.
  const seen = new Set<number>();
  // An explicit work list, not recursion: a deep chain in a 16 MiB JSON chunk must not overflow the stack.
  // Nodes are marked when queued, so the list never holds more entries than there are distinct nodes.
  const work: Entry[] = [];
  const enqueueAll = (indices: unknown, parent: Entry | undefined, what: string) => {
    for (const index of array(indices, what)) {
      const node = isIndex(index) ? nodes[index] : undefined;
      if (!isIndex(index) || !isObject(node)) refuse(`the ${what} list names a missing node.`);
      if (seen.has(index)) refuse('a node is reached more than once in the scene hierarchy.');
      seen.add(index);
      work.push({ node, parent });
    }
  };
  enqueueAll(scene.nodes, undefined, 'scene nodes');
  for (let next = work.pop(); next; next = work.pop()) {
    if (next.node.mesh === mesh) {
      if (isObject(next.node.extensions) && 'EXT_mesh_gpu_instancing' in next.node.extensions) refuse('GPU-instanced splat nodes are not supported.');
      found.push(next);
    }
    enqueueAll(next.node.children, next, 'node children');
  }
  if (found.length !== 1) refuse(`the splat primitive is instanced by ${found.length} nodes of the scene; one is supported.`);
  let world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let entry: Entry | undefined = found[0]; entry; entry = entry.parent) world = multiply4(localMatrix(entry.node), world);
  assertSimilarity(world);
  return world;
}

/**
 * The renderer places captures by a similarity only (`decomposeSimilarity` in
 * renderer gaussian-placement.ts, same tolerance). Checked here so a node it cannot
 * apply is refused before decoding, without loading the renderer's Gaussian module.
 */
function assertSimilarity(m: readonly number[]): void {
  if (m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1) refuse('the node transform is not affine.');
  const magnitude = Math.max(...[0, 1, 2, 4, 5, 6, 8, 9, 10].map(i => Math.abs(m[i])));
  if (!(magnitude > 0)) refuse('the node transform has no linear part.');
  const c = [0, 4, 8].map(first => [m[first] / magnitude, m[first + 1] / magnitude, m[first + 2] / magnitude]);
  const dot = (a: number, b: number) => c[a][0] * c[b][0] + c[a][1] * c[b][1] + c[a][2] * c[b][2];
  const unit2 = (dot(0, 0) + dot(1, 1) + dot(2, 2)) / 3;
  if ([[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]].some(([a, b]) => !(Math.abs(dot(a, b) - (a === b ? unit2 : 0)) <= 1e-6 * unit2))) {
    refuse('the node transform has shear or non-uniform scale; splats are placed by uniform scale, rotation and translation only.');
  }
  const determinant = c[0][0] * (c[1][1] * c[2][2] - c[1][2] * c[2][1]) - c[1][0] * (c[0][1] * c[2][2] - c[0][2] * c[2][1])
    + c[2][0] * (c[0][1] * c[1][2] - c[0][2] * c[1][1]);
  if (determinant < 0) refuse('the node transform mirrors the splats, which is not supported.');
}

/** A dequantizing element reader per component type (glTF normalized-integer rules). */
function reader(view: DataView, type: number, normalized: boolean): (at: number) => number {
  switch (type) {
    case FLOAT: return at => view.getFloat32(at, true);
    case BYTE: return normalized ? at => Math.max(view.getInt8(at) / 127, -1) : at => view.getInt8(at);
    case UNSIGNED_BYTE: return normalized ? at => view.getUint8(at) / 255 : at => view.getUint8(at);
    case SHORT: return normalized ? at => Math.max(view.getInt16(at, true) / 32767, -1) : at => view.getInt16(at, true);
    default: return normalized ? at => view.getUint16(at, true) / 65535 : at => view.getUint16(at, true);
  }
}

/**
 * Rows [start, end) as PLY-named channels (`gaussianDecodedChannels` order), written
 * into arrays from `take`, plus the f64 source centres. Each bufferView's span of the
 * window is read once. Throws on a negative scale or an opacity outside [0, 1].
 */
export async function readGltfSplatRows(file: Blob, layout: GltfSplatLayout, start: number, end: number,
  take: (name: string, length: number) => Float32Array): Promise<{ columns: { name: string; data: Float32Array }[]; positions: Float64Array }> {
  const rows = end - start;
  const items = [layout.position, layout.rotation, layout.scale, layout.opacity, ...layout.sh];
  // One read per run of overlapping accessor ranges: interleaved attributes share one, attributes stored as blocks do not.
  type Span = { from: number; to: number; view?: DataView };
  const ranges = items.flatMap(item => item.offset === undefined ? [] : [{ item,
    from: item.offset + start * item.stride, to: item.offset + (end - 1) * item.stride + item.size * COMPONENT_BYTES[item.componentType] }]);
  ranges.sort((a, b) => a.from - b.from);
  const spans = new Map<GltfSplatAccessor, Span>();
  let span: Span | undefined;
  for (const range of ranges) {
    if (!span || range.from >= span.to) span = { from: range.from, to: range.to };
    else span.to = Math.max(span.to, range.to);
    spans.set(range.item, span);
  }
  await Promise.all([...new Set(spans.values())].map(async s => { s.view = new DataView(await file.slice(s.from, s.to).arrayBuffer()); }));
  /** Element `k` of `item` for every row into `out[row * every]`; zeros for an accessor without a bufferView. */
  const read = (item: GltfSplatAccessor, k: number, out: Float32Array | Float64Array, every = 1, first = 0) => {
    const span = spans.get(item);
    if (!span?.view || item.offset === undefined) { for (let row = 0; row < rows; row++) out[first + row * every] = 0; return; }
    const value = reader(span.view, item.componentType, item.normalized);
    const base = item.offset + start * item.stride + k * COMPONENT_BYTES[item.componentType] - span.from;
    for (let row = 0; row < rows; row++) out[first + row * every] = value(base + row * item.stride);
  };
  const columns: { name: string; data: Float32Array }[] = [];
  const fill = (name: string, item: GltfSplatAccessor, k: number) => {
    const data = take(name, rows);
    read(item, k, data);
    columns.push({ name, data });
    return data;
  };
  const positions = new Float64Array(rows * 3);
  ['x', 'y', 'z'].forEach((name, axis) => {
    read(layout.position, axis, positions, 3, axis);
    const data = take(name, rows);
    for (let row = 0; row < rows; row++) data[row] = positions[row * 3 + axis];
    columns.push({ name, data });
  });
  // glTF stores (x, y, z, w); PLY rot_0 is w.
  [3, 0, 1, 2].forEach((k, i) => fill(`rot_${i}`, layout.rotation, k));
  for (let axis = 0; axis < 3; axis++) {
    const data = fill(`scale_${axis}`, layout.scale, axis);
    for (let row = 0; row < rows; row++) {
      const value = data[row];
      if (!(value >= 0) || value === Infinity) throw new Error(`glTF Gaussian splats: scale ${value} at row ${start + row} is negative or not finite.`);
      data[row] = Math.log(Math.max(MIN_SCALE, value));
    }
  }
  const opacity = fill('opacity', layout.opacity, 0);
  for (let row = 0; row < rows; row++) {
    const value = opacity[row];
    if (!(value >= 0 && value <= 1)) throw new Error(`glTF Gaussian splats: opacity ${value} at row ${start + row} is outside [0, 1].`);
    const clamped = Math.min(1 - OPACITY_EPSILON, Math.max(OPACITY_EPSILON, value));
    opacity[row] = Math.log(clamped / (1 - clamped));
  }
  for (let c = 0; c < 3; c++) fill(`f_dc_${c}`, layout.sh[0], c);
  const basis = layout.sh.length - 1;
  for (let c = 0; c < 3; c++) for (let b = 1; b <= basis; b++) fill(`f_rest_${c * basis + b - 1}`, layout.sh[b], c);
  return { columns, positions };
}
