// SPDX-License-Identifier: MPL-2.0
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { glb, gltfSplatGlb, plyOf, splatRows, type FixtureOptions } from '../../test/gltf-splat-fixture.js';
import { inspectGaussianAdmission } from './gaussianAdmission.js';
import { resolveGltfModelFiles } from '../../services/gltf-bundle.js';
import { gaussianUploadPlacement } from './gaussianCaptureFrame.js';
import { decodeGaussianFile } from './gaussianDecode.js';
import { openGaussianDecodeStream } from './gaussianDecodeStream.js';

const file = (bytes: Uint8Array, name = 'capture.glb') => new File([bytes as BlobPart], name);
const inspect = async (f: File) => inspectGaussianAdmission(f, await f.slice(0, 4096).arrayBuffer());
const glbOf = (degree: number, options?: FixtureOptions, count = 4) => file(gltfSplatGlb(splatRows(count, degree), options));

function close(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance: number, what: string) {
  assert.equal(actual.length, expected.length, what);
  for (let i = 0; i < actual.length; i++) assert.ok(Math.abs(actual[i] - expected[i]) <= tolerance, `${what}[${i}]: ${actual[i]} vs ${expected[i]}`);
}

for (const degree of [0, 3]) it(`decodes KHR_gaussian_splatting SH${degree} to the same channels as the equivalent PLY`, async () => {
  const rows = splatRows(5, degree);
  const [gltf, ply] = await Promise.all([decodeGaussianFile(file(gltfSplatGlb(rows))), decodeGaussianFile(file(plyOf(rows), 'same.ply'))]);
  assert.equal(gltf.count, 5);
  assert.equal(gltf.shDegree, degree);
  assert.deepEqual(Object.keys(gltf.columns).sort(), Object.keys(ply.columns).sort());
  for (const name of Object.keys(ply.columns)) close(gltf.columns[name], ply.columns[name], 1e-5, name);
  close(gltf.decodeOrigin, ply.decodeOrigin, 1e-6, 'decodeOrigin');
  close(gltf.centerBounds.min, ply.centerBounds.min, 1e-6, 'min');
  assert.deepEqual(gltf.sourceTransform, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
});

it('dequantizes normalized accessors and reads an interleaved bufferView once per window', async () => {
  const rows = splatRows(5, 1);
  const float = await decodeGaussianFile(file(gltfSplatGlb(rows)));
  for (const options of [{ quantized: true }, { quantized: true, interleaved: true }, { interleaved: true }]) {
    const quantized = await decodeGaussianFile(file(gltfSplatGlb(rows, options)));
    for (const name of ['x', 'y', 'z']) close(quantized.columns[name], float.columns[name], 1 / 32767, name);
    for (const name of ['rot_0', 'rot_1', 'rot_2', 'rot_3']) close(quantized.columns[name], float.columns[name], 1 / 32767, name);
    // log(s) of a unorm16 scale; logit of a unorm8 opacity (half a step in linear terms).
    for (const name of ['scale_0', 'scale_1', 'scale_2']) close(quantized.columns[name], float.columns[name], 1e-3, name);
    close(quantized.columns.opacity, float.columns.opacity, 0.02, 'opacity');
    close(quantized.columns.f_rest_8, float.columns.f_rest_8, 0, 'f_rest_8');
  }
  // One window over one interleaved bufferView is one read.
  const interleaved = file(gltfSplatGlb(rows, { interleaved: true }));
  const reads: number[] = [];
  const slice = interleaved.slice.bind(interleaved);
  const stream = await openGaussianDecodeStream(interleaved, 5);
  interleaved.slice = (start?: number, end?: number) => { reads.push(start ?? 0); return slice(start, end); };
  try { await stream.rows(0, 5); } finally { await stream.close(); }
  assert.equal(reads.length, 1);
});

it('#12083: walks a node chain deeper than the call stack without overflowing', async () => {
  const depth = 50_000;
  const admission = await inspect(glbOf(0, {
    mutate: json => {
      json.nodes = Array.from({ length: depth }, (_, i) => (i === depth - 1 ? { mesh: 0 } : { children: [i + 1] }));
    },
  }));
  assert.equal(admission.kind, 'capture');
});

it('streams windows that split rows and carries the node transform into the summary', async () => {
  const rows = splatRows(7, 2);
  const node = { translation: [10, 20, 30], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [2, 2, 2] };
  const whole = await decodeGaussianFile(file(gltfSplatGlb(rows, { node })));
  const stream = await openGaussianDecodeStream(file(gltfSplatGlb(rows, { node })), 3);
  try {
    assert.equal(stream.summary.count, 7);
    assert.equal(stream.summary.effectiveShDegree, 2);
    const transform = stream.summary.sourceTransform!;
    close(transform, [0, 0, -2, 0, 0, 2, 0, 0, 2, 0, 0, 0, 10, 20, 30, 1], 1e-12, 'sourceTransform');
    const part = await stream.rows(2, 4);
    for (const name of Object.keys(whole.columns)) close(part[name], whole.columns[name].subarray(2, 6), 0, name);
  } finally { await stream.close(); }
  // placement · node · T(origin): rows go to world = node · source position.
  const upload = gaussianUploadPlacement([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1], whole);
  const [x, y, z] = [0, 1, 2].map(axis => whole.columns[['x', 'y', 'z'][axis]][1]);
  const world = [0, 1, 2].map(r => upload[r] * x + upload[4 + r] * y + upload[8 + r] * z + upload[12 + r]);
  const [sx, sy, sz] = rows.positions[1];
  close(world, [5 + 10 + 2 * sz, 20 + 2 * sy, 30 - 2 * sx], 1e-6, 'world');
});

it('composes a node hierarchy and refuses node transforms the renderer cannot place', async () => {
  const hierarchy = glbOf(0, { mutate: json => { json.nodes = [{ children: [1], translation: [1, 2, 3] }, { mesh: 0, scale: [3, 3, 3] }]; } });
  assert.deepEqual(await inspect(hierarchy), { kind: 'capture', format: 'gltf-splat', count: 4, shDegree: 0 });
  const stream = await openGaussianDecodeStream(hierarchy, 4);
  const { sourceTransform, ...withoutTransform } = stream.summary;
  try { assert.deepEqual(sourceTransform, [3, 0, 0, 0, 0, 3, 0, 0, 0, 0, 3, 0, 1, 2, 3, 1]); }
  finally { await stream.close(); }
  // r4736570726 (defensive): a known summary that lacks the transform still places by the file's node.
  const reopened = await openGaussianDecodeStream(hierarchy, 4, withoutTransform);
  try { assert.deepEqual(reopened.summary.sourceTransform, sourceTransform); }
  finally { await reopened.close(); }
  for (const [node, reason] of [[{ scale: [1, 2, 1] }, /shear or non-uniform/], [{ scale: [-1, 1, 1] }, /mirrors/],
    [{ matrix: [1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }, /not affine/]] as const) {
    const admission = await inspect(glbOf(0, { node }));
    assert.equal(admission.kind === 'invalid' && admission.reason.match(reason) !== null, true, JSON.stringify(node));
  }
});

it('keeps an ordinary GLB ordinary and admits the extension whether or not it is required', async () => {
  const mesh = glb({ asset: { version: '2.0' }, scenes: [{ nodes: [] }], meshes: [{ primitives: [{ attributes: {} }] }] });
  assert.deepEqual(await inspect(file(mesh)), { kind: 'ordinary' });
  // Mentions the extension name but no primitive carries it.
  assert.deepEqual(await inspect(file(glb({ asset: { version: '2.0' }, extensionsUsed: ['KHR_gaussian_splatting'] }))), { kind: 'ordinary' });
  // Mesh content beside splats keeps the pre-splat behaviour: a mesh model.
  assert.deepEqual(await inspect(glbOf(0, { mutate: json => { json.meshes.push({ primitives: [{ attributes: { POSITION: 0 } }] }); } })), { kind: 'ordinary' });
  // An unknown kernel falls back to ellipse (spec).
  const kernel = await inspect(glbOf(0, { mutate: json => { json.meshes[0].primitives[0].extensions.KHR_gaussian_splatting.kernel = 'customShape'; } }));
  assert.equal(kernel.kind, 'capture');
  for (const required of [false, true]) {
    const admission = await inspect(glbOf(3, { mutate: json => { if (required) json.extensionsRequired = ['KHR_gaussian_splatting']; } }));
    assert.equal(admission.kind === 'capture' && admission.format, 'gltf-splat');
  }
});

const refusals: Array<[string, FixtureOptions['mutate'], RegExp]> = [
  ['a missing degree-2 coefficient', json => { delete json.meshes[0].primitives[0].attributes['KHR_gaussian_splatting:SH_DEGREE_2_COEF_3']; }, /degree 2 is incomplete/],
  ['a missing DC term', json => { delete json.meshes[0].primitives[0].attributes['KHR_gaussian_splatting:SH_DEGREE_0_COEF_0']; }, /SH_DEGREE_0_COEF_0/],
  ['an unknown splat attribute', json => { json.meshes[0].primitives[0].attributes['KHR_gaussian_splatting:SH_DEGREE_1_COEF_5'] = 0; }, /unknown attribute/],
  ['SPZ compression', json => { json.meshes[0].primitives[0].extensions.KHR_gaussian_splatting.extensions = { KHR_gaussian_splatting_compression_spz: {} }; }, /SPZ/],
  // CesiumJS's tower sample: SPZ 2 required, its data only in the compressed stream (no accessor bufferViews).
  ['required SPZ 2 compression', json => {
    json.extensionsRequired = ['KHR_gaussian_splatting', 'KHR_gaussian_splatting_compression_spz_2'];
    json.meshes[0].primitives[0].extensions.KHR_gaussian_splatting.extensions = { KHR_gaussian_splatting_compression_spz_2: { bufferView: 0 } };
  }, /SPZ compression \(KHR_gaussian_splatting_compression_spz_2\)/],
  ['SPZ compression listed only as required', json => { json.extensionsRequired = ['KHR_gaussian_splatting', 'KHR_gaussian_splatting_compression_spz']; }, /SPZ compression \(KHR_gaussian_splatting_compression_spz\)/],
  ['SPZ 2 compression listed only as used', json => { json.extensionsUsed = ['KHR_gaussian_splatting', 'KHR_gaussian_splatting_compression_spz_2']; }, /SPZ compression \(KHR_gaussian_splatting_compression_spz_2\)/],
  // Not listed as required: admitted as a capture, it then failed decoding as "Degenerate Gaussian rotation".
  ['SPZ 2 compression not listed as required', json => {
    json.meshes[0].primitives[0].extensions.KHR_gaussian_splatting.extensions = { KHR_gaussian_splatting_compression_spz_2: { bufferView: 0 } };
    for (const accessor of json.accessors) delete accessor.bufferView;
  }, /SPZ compression \(KHR_gaussian_splatting_compression_spz_2\)/],
  ['a linear colour space', json => { json.meshes[0].primitives[0].extensions.KHR_gaussian_splatting.colorSpace = 'lin_rec709_display'; }, /colorSpace/],
  ['a missing kernel', json => { delete json.meshes[0].primitives[0].extensions.KHR_gaussian_splatting.kernel; }, /kernel/],
  ['a TRIANGLES primitive', json => { json.meshes[0].primitives[0].mode = 4; }, /POINTS/],
  ['two splat primitives', json => { json.meshes[0].primitives.push(json.meshes[0].primitives[0]); }, /2 splat primitives/],
  ['two instances', json => { json.nodes.push({ mesh: 0 }); json.scenes[0].nodes.push(1); }, /instanced by 2 nodes/],
  // #12083 review rounds: malformed hierarchy shapes are refused, not defaulted.
  ['a malformed scene index', json => { json.scene = '0'; }, /scene index is malformed/],
  ['a non-array children list', json => { json.nodes = [{ children: { 0: 1 } }, { mesh: 0 }]; }, /node children list is malformed/],
  ['a missing root node', json => { json.scenes[0].nodes = [7]; }, /scene nodes list names a missing node/],
  ['a non-array nodes list', json => { json.nodes = { 0: { mesh: 0 } }; }, /the nodes list is malformed/],
  ['a non-array scenes list', json => { json.scenes = { 0: json.scenes[0] }; }, /the scenes list is malformed/],
  ['a scene index past the scenes', json => { json.scene = 3; }, /scene index 3 names a missing scene/],
  ['a non-array extensionsRequired', json => { json.extensionsRequired = { 0: 'EXT_meshopt_compression' }; }, /extensionsRequired list is malformed/],
  ['a non-array accessors list', json => { json.accessors = { ...json.accessors }; }, /the accessors list is malformed/],
  ['a non-array bufferViews list', json => { json.bufferViews = { ...json.bufferViews }; }, /the bufferViews list is malformed/],
  ['a non-array buffers list', json => { json.buffers = { ...json.buffers }; }, /the buffers list is malformed/],
  ['a skinned splat node', json => { json.nodes[0].skin = 0; }, /skinned splat nodes/],
  ['no scene at all', json => { delete json.scene; json.scenes = []; }, /file has no scene/],
  ['a malformed scene entry', json => { json.scenes = [null]; }, /scene at index 0 is malformed/],
  ['a malformed matrix on the splat chain', json => { json.nodes = [{ children: [1], matrix: [1, 2] }, { mesh: 0 }]; }, /node matrix is malformed/],
  ['a missing child node', json => { json.nodes = [{ children: [7] }, { mesh: 0 }]; }, /node children list names a missing node/],
  ['a repeated child', json => { json.nodes = [{ children: Array(1000).fill(1) }, { mesh: 0 }]; }, /reached more than once/],
  ['a node with two parents', json => { json.nodes = [{ children: [2] }, { children: [2] }, { mesh: 0 }]; json.scenes[0].nodes = [0, 1]; }, /reached more than once/],
  ['an external buffer', json => { json.buffers[0].uri = 'splats.bin'; }, /BIN chunk/],
  ['a sparse accessor', json => { json.accessors[0].sparse = { count: 1 }; }, /sparse/],
  ['an unnormalized integer rotation', json => { json.accessors[1].componentType = 5122; }, /component type/],
  ['a short accessor', json => { json.accessors[2].count = 3; }, /3 elements/],
  ['an unsupported required extension', json => { json.extensionsRequired = ['EXT_meshopt_compression']; }, /EXT_meshopt_compression/],
  ['a bufferView past the BIN chunk', json => { json.bufferViews.at(-1).byteLength += 64; }, /outside buffer 0/],
  // #12083 CodeRabbit round: framing, strides, buffer bounds and composed transforms.
  ['a bufferView reaching 2 bytes into BIN padding past buffer 0', json => { json.buffers[0].byteLength -= 2; }, /outside buffer 0/],
  ['buffer 0 without a byteLength', json => { delete json.buffers[0].byteLength; }, /buffer 0 has no valid byteLength/],
  ['buffer 0 with a zero byteLength', json => { json.buffers[0].byteLength = 0; }, /buffer 0 has no valid byteLength/],
  ['buffer 0 larger than the BIN chunk', json => { json.buffers[0].byteLength += 64; }, /declares more bytes than the BIN chunk/],
  ['a byteStride above the glTF maximum of 252', json => { json.bufferViews[0].byteStride = 256; }, /invalid byteStride/],
  ['an object in extensionsRequired with a non-callable toString', json => { json.extensionsRequired = [{ toString: 1 }]; }, /unsupported extension a value of type object/],
  ['an accessor type that is an object with a non-callable toString', json => { json.accessors[0].type = { toString: 1 }; }, /must be VEC3, not a value of type object/],
  ['a node chain whose translations overflow', json => { json.nodes = [{ children: [1], translation: [1e308, 0, 0] }, { mesh: 0, translation: [1e308, 0, 0] }]; }, /composed node transform is not finite/],
  ['a node scale below the float32 normal range', json => { json.nodes[0].scale = [1e-39, 1e-39, 1e-39]; }, /outside the renderer's float32 range/],
];
for (const [name, mutate, reason] of refusals) it(`refuses ${name} before decoding, as a glTF capture`, async () => {
  const admission = await inspect(glbOf(2, { mutate }));
  assert.equal(admission.kind, 'invalid', name);
  assert.ok(admission.kind === 'invalid');
  assert.match(admission.reason, reason);
  assert.equal(admission.format, 'gltf-splat');
  await assert.rejects(decodeGaussianFile(glbOf(2, { mutate })), reason);
});

it('reports launch-limit breaches from the declared counts without reading rows', async () => {
  const zeros = (count: number, degree: number) => file(gltfSplatGlb(splatRows(1, degree), {
    mutate: json => { for (const accessor of json.accessors) { delete accessor.bufferView; accessor.count = count; } },
  }));
  const splats = await inspect(zeros(1_000_001, 0));
  assert.equal(splats.kind === 'invalid' && splats.breach?.limit, 'capture-splats');
  const sh = await inspect(file(gltfSplatGlb(splatRows(1, 3), {
    mutate: json => {
      const attributes = json.meshes[0].primitives[0].attributes;
      for (let n = 0; n <= 8; n++) attributes[`KHR_gaussian_splatting:SH_DEGREE_4_COEF_${n}`] = attributes['KHR_gaussian_splatting:SH_DEGREE_0_COEF_0'];
    },
  })));
  assert.equal(sh.kind === 'invalid' && sh.breach?.limit, 'sh-degree');
});

it('#12083: refuses a splat GLB over the capture byte limit, and leaves a large mesh GLB ordinary', async () => {
  const huge = (bytes: Uint8Array) => { const f = file(bytes); Object.defineProperty(f, 'size', { value: 612_300_000 }); return f; };
  const splats = await inspect(huge(gltfSplatGlb(splatRows(4, 0))));
  assert.deepEqual(splats.kind === 'invalid' && splats.breach, { limit: 'capture-bytes', bytes: 612_300_000 });
  assert.equal(splats.kind === 'invalid' && splats.format, 'gltf-splat');
  const mesh = await inspect(huge(glb({ asset: { version: '2.0' }, meshes: [{ primitives: [{ attributes: {} }] }] })));
  assert.deepEqual(mesh, { kind: 'ordinary' });
});

it('rejects negative scale and out-of-range opacity rows in the decoder, and draws a zero scale flat', async () => {
  const scale = splatRows(3, 0);
  scale.scales[1][2] = -0.5;
  await assert.rejects(decodeGaussianFile(file(gltfSplatGlb(scale))), /scale -0.5 at row 1/);
  scale.scales[1][2] = 0;
  const flat = await decodeGaussianFile(file(gltfSplatGlb(scale)));
  assert.equal(flat.columns.scale_2[1], Math.fround(Math.log(1e-10)));
  const opacity = splatRows(3, 0);
  opacity.opacities[2] = 1.5;
  await assert.rejects(decodeGaussianFile(file(gltfSplatGlb(opacity))), /opacity 1.5 at row 2/);
  // Exactly 0 and 1 are legal and decode to the PLY path's saturated logits.
  const edges = splatRows(2, 0);
  edges.opacities = [0, 1];
  const decoded = await decodeGaussianFile(file(gltfSplatGlb(edges)));
  close(decoded.columns.opacity, [-Math.log((1 - 1e-6) / 1e-6), Math.log((1 - 1e-6) / 1e-6)], 1e-4, 'opacity');
});

it('reads only the window rows of attributes stored as blocks in one bufferView', async () => {
  const rows = splatRows(64, 1);
  const blocks = file(gltfSplatGlb(rows, {
    mutate: json => {
      json.accessors.forEach((accessor: Record<string, unknown>) => {
        accessor.byteOffset = json.bufferViews[accessor.bufferView as number].byteOffset;
        accessor.bufferView = 0;
      });
      json.bufferViews = [{ buffer: 0, byteOffset: 0, byteLength: json.buffers[0].byteLength }];
    },
  }));
  const expected = await decodeGaussianFile(file(gltfSplatGlb(rows)));
  const reads: number[] = [];
  const slice = blocks.slice.bind(blocks);
  blocks.slice = (start?: number, end?: number) => { reads.push((end ?? blocks.size) - (start ?? 0)); return slice(start, end); };
  const stream = await openGaussianDecodeStream(blocks, 16);
  reads.length = 0; // row reads only, not the header probe or the summary pass
  try {
    const window = await stream.rows(16, 16);
    for (const name of Object.keys(expected.columns)) close(window[name], expected.columns[name].subarray(16, 32), 0, name);
  } finally { await stream.close(); }
  // 16 rows of 25 floats at most per read (one attribute block), never the whole 64-row BIN chunk.
  // Each read covers at most one 16-row window of one attribute block: the widest, ROTATION, is
  // 16 rows x 16 bytes. Reading a whole 64-row block (up to 1,024 bytes) fails this.
  assert.ok(reads.length > 0 && Math.max(...reads) <= 16 * 16, `largest row read ${Math.max(...reads)}`);
});

it('r4736570726: a known summary cannot give a capture a node transform its file does not have', async () => {
  const ply = file(plyOf(splatRows(4, 0)), 'plain.ply');
  const first = await openGaussianDecodeStream(ply, 4);
  const known = first.summary;
  await first.close();
  const reopened = await openGaussianDecodeStream(ply, 4, { ...known, sourceTransform: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1] });
  try { assert.equal(reopened.summary.sourceTransform, undefined); }
  finally { await reopened.close(); }
});

it('r4736608947: admits a splat GLB that spells the extension with JSON escapes', async () => {
  const escaped = gltfSplatGlb(splatRows(2, 0), {
    mutate: json => {
      const primitive = json.meshes[0].primitives[0];
      primitive.attributes = Object.fromEntries(Object.entries(primitive.attributes).map(([name, index]) => [name.replace('KHR_gaussian_splatting', 'KHR_gaussian_\\u0073platting'), index]));
      primitive.extensions = { 'KHR_gaussian_\\u0073platting': primitive.extensions.KHR_gaussian_splatting };
      json.extensionsUsed = ['KHR_gaussian_\\u0073platting'];
    },
  });
  // JSON.stringify escaped the backslash; make it a real \u0073 escape, with a space after the
  // string so the GLB chunk lengths stay the same.
  const jsonEnd = 20 + new DataView(escaped.buffer).getUint32(12, true);
  const text = new TextDecoder().decode(escaped.subarray(20, jsonEnd)).replace(/\\\\u0073([^"]*)"/g, '\\u0073$1" ');
  const json = new TextEncoder().encode(text);
  assert.equal(json.length, jsonEnd - 20);
  assert.ok(!text.includes('KHR_gaussian_splatting') && text.includes('KHR_gaussian_\\u0073platting'));
  escaped.set(json, 20);
  const admission = await inspect(file(escaped));
  assert.equal(admission.kind === 'capture' && admission.format, 'gltf-splat');
});

it('r4736608959: keeps small positive scales, and raises collapsed ones so the capture still loads', async () => {
  const rows = splatRows(2, 0);
  rows.scales[0][1] = 1e-8;
  rows.scales[1][1] = 1e-30; // f32 variance would underflow to 0 and refuse the whole capture
  const decoded = await decodeGaussianFile(file(gltfSplatGlb(rows)));
  assert.equal(decoded.columns.scale_1[0], Math.fround(Math.log(Math.fround(1e-8))));
  assert.equal(decoded.columns.scale_1[1], Math.fround(Math.log(1e-10)));
});

it('#12083: keeps a mesh GLB with non-ASCII escapes in its names on the byte-scan early-out', async () => {
  // \u00e9 cannot spell the extension name, so the probe never parses this JSON. JSON.stringify
  // doubles the backslash; make it a real escape, with a space after the string to keep the length.
  const mesh = glb({ asset: { version: '2.0' }, nodes: [{ name: 'Caf\\u00e9' }] });
  const jsonEnd = 20 + new DataView(mesh.buffer).getUint32(12, true);
  const text = new TextDecoder().decode(mesh.subarray(20, jsonEnd)).replace(/\\\\u00e9([^"]*)"/g, '\\u00e9$1" ');
  assert.ok(text.includes('Caf\\u00e9"') && !text.includes('\\\\'));
  mesh.set(new TextEncoder().encode(text), 20);
  const parse = JSON.parse;
  let parsed = 0;
  JSON.parse = ((...args: Parameters<typeof JSON.parse>) => { parsed++; return parse(...args); }) as typeof JSON.parse;
  try { assert.deepEqual(await inspect(file(mesh)), { kind: 'ordinary' }); } finally { JSON.parse = parse; }
  assert.equal(parsed, 0);
});

it('#12083: treats a null scene index or child list as absent', async () => {
  const admission = await inspect(glbOf(0, { mutate: json => { json.scene = null; Object.assign(json.nodes[0], { children: null, translation: null, rotation: null, scale: null, matrix: null, skin: null });
    Object.assign(json.meshes[0].primitives[0], { indices: null, targets: null }); } }));
  assert.equal(admission.kind, 'capture');
});

it('#12083: evaluates only the splat node chain, where a matrix wins over TRS', async () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const splat = glbOf(0, {
    mutate: json => {
      Object.assign(json.nodes[0], { matrix: [...identity.slice(0, 12), 5, 0, 0, 1], translation: [10, 0, 0] });
      // A sibling camera with a malformed transform is not on the chain.
      json.nodes.push({ camera: 0, matrix: [1, 2, 3], rotation: [0, 0, 0] });
      json.scenes[0].nodes.push(1);
    },
  });
  assert.equal((await inspect(splat)).kind, 'capture');
  const stream = await openGaussianDecodeStream(splat, 4);
  try { assert.deepEqual(stream.summary.sourceTransform, [...identity.slice(0, 12), 5, 0, 0, 1]); }
  finally { await stream.close(); }
});

it('#12083: refuses a malformed matrix beside TRS without claiming to use it', async () => {
  const warn = console.warn;
  const warnings: unknown[] = [];
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  let admission;
  try { admission = await inspect(glbOf(0, { node: { matrix: [1, 2], translation: [0, 0, 0] } })); } finally { console.warn = warn; }
  assert.equal(admission.kind === 'invalid' && /node matrix is malformed/.test(admission.reason), true);
  assert.deepEqual(warnings, []);
});

it('#12083: refuses a GLB whose declared length ends before its JSON chunk', async () => {
  const bytes = gltfSplatGlb(splatRows(2, 0), { mutate: json => { for (const accessor of json.accessors) delete accessor.bufferView; } });
  new DataView(bytes.buffer).setUint32(8, 12, true);
  const admission = await inspect(file(bytes));
  assert.equal(admission.kind === 'invalid' && /ends before its JSON chunk/.test(admission.reason), true);
});

it('#12083: decodes a GLB whose BIN chunk carries padding past buffer 0 exactly like an unpadded one', async () => {
  const rows = splatRows(2, 0);
  const plain = await decodeGaussianFile(file(gltfSplatGlb(rows)));
  // Gaps of 3, 2 and 1 bytes are the spec's padding; 4 and 8 are past it, a validator warning loaders accept.
  // binTail 9 also leaves 9 unused bytes inside buffer 0 past its last view.
  for (const [options, gap] of [[{ binTail: 1 }, 3], [{ binTail: 2 }, 2], [{ binTail: 3 }, 1], [{ binTail: 9 }, 3], [{ binPadding: 4 }, 4], [{ binPadding: 8 }, 8]] as const) {
    const bytes = gltfSplatGlb(rows, options);
    const view = new DataView(bytes.buffer);
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true))));
    assert.equal(view.getUint32(20 + view.getUint32(12, true), true) - json.buffers[0].byteLength, gap, 'fixture gap');
    const padded = file(bytes);
    assert.equal((await inspect(padded)).kind, 'capture', `padding gap ${gap}`);
    const decoded = await decodeGaussianFile(padded);
    for (const name of Object.keys(plain.columns)) close(decoded.columns[name], plain.columns[name], 0, `${name} (gap ${gap})`);
  }
});

it('#12083: a headerless .splat whose first bytes spell glTF stays a .splat capture', async () => {
  const record = new Uint8Array(32);
  const view = new DataView(record.buffer);
  view.setUint32(0, 0x46546c67, true); // X: the bytes 'glTF'; Y = 0 is not GLB version 2
  view.setFloat32(12, 0.5, true);
  record[27] = 255;
  const admission = await inspect(new File([record], 'capture.splat'));
  assert.equal(admission.kind === 'capture' && admission.format, 'splat');
  // A framed GLB named .splat is still read as a GLB (here an ordinary one).
  assert.deepEqual(await inspect(file(glb({ asset: { version: '2.0' } }), 'mesh.splat')), { kind: 'ordinary' });
});

it('#12083: the SH fixture gives every basis and channel a distinct payload', () => {
  const sh = splatRows(3, 3).sh;
  for (let i = 0; i < 3; i++) {
    const perRow = sh.map(basis => basis[i].join(','));
    assert.equal(new Set(perRow).size, perRow.length, `row ${i}: two SH bases share a payload`);
    for (const [b, basis] of sh.entries()) assert.equal(new Set(basis[i]).size, 3, `row ${i} basis ${b}: two channels match`);
  }
});

it('#12083: a .gltf picked with its .bin opens as a capture (the bundle step packs a GLB first)', async () => {
  const bytes = gltfSplatGlb(splatRows(4, 0), { node: { translation: [1, 2, 3] } });
  const view = new DataView(bytes.buffer);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  const bin = bytes.subarray(28 + jsonLength, 28 + jsonLength + view.getUint32(20 + jsonLength, true));
  json.buffers[0].uri = 'capture.bin';
  const [packed, ...rest] = await resolveGltfModelFiles([
    new File([JSON.stringify(json)], 'capture.gltf'), new File([bin as BlobPart], 'capture.bin'),
  ]);
  assert.equal(rest.length, 0);
  assert.deepEqual(await inspect(packed), { kind: 'capture', format: 'gltf-splat', count: 4, shDegree: 0 });
  // The packed rows decode exactly like the original GLB's.
  const [fromBundle, direct] = await Promise.all([decodeGaussianFile(packed), decodeGaussianFile(file(bytes))]);
  assert.deepEqual(Object.keys(fromBundle.columns).sort(), Object.keys(direct.columns).sort());
  for (const name of Object.keys(direct.columns)) close(fromBundle.columns[name], direct.columns[name], 0, name);
  close(fromBundle.decodeOrigin, direct.decodeOrigin, 0, 'decodeOrigin');
  assert.deepEqual(direct.sourceTransform, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]);
  assert.deepEqual(fromBundle.sourceTransform, direct.sourceTransform);
});
