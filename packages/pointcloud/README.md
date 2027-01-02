# @ifc-lite/pointcloud

Install this package to decode point clouds or COPC octrees into `DecodedPointChunk` arrays for [`@ifc-lite/renderer`](https://www.npmjs.com/package/@ifc-lite/renderer) or headless processing.

Renderer-agnostic point cloud decoders for ifc-lite. It reads LAS, LAZ, PLY,
PCD, E57, PTS and XYZ files (see
[Streaming decode worker](#streaming-decode-worker-zero-vite-config)), COPC
octrees, and the three IFCx point cloud attribute schemas authored by
buildingSMART:

- `pcd::base64` — full PCD file (PCL format) embedded as base64. Supports
  ASCII, binary, and LZF-compressed `binary_compressed` payloads.
- `points::array` — inline JSON `{ positions: number[][], colors?: number[][] }`.
- `points::base64` — `{ positions: base64-Float32, colors?: base64-Float32 }`.

## Installation

```bash
npm install @ifc-lite/pointcloud
```

## Decode IFCX point attributes

```ts
import { decodeIfcxPointAttribute } from '@ifc-lite/pointcloud';

// One IFCX node's attribute map, e.g. from a parsed .ifcx document
declare const node: { attributes: ReadonlyMap<string, unknown> };

const chunk = decodeIfcxPointAttribute(node.attributes);
if (chunk) {
  console.log(`${chunk.pointCount} points`, chunk.bbox);
  // chunk.positions, chunk.colors are ready for GPU upload
}
```

The decoders are also published on their own as `@ifc-lite/pointcloud/ifcx`. That entry leaves out the LAS/LAZ/E57 streaming sources, so esbuild, wrangler and other bundlers without a Vite asset pipeline can bundle it.

For native import or coordinate processing, `decodeIfcxPointSource(attributes)`
returns authored numeric channels before float32 staging: owned `Float64Array`
`positions` and optional normalized RGB `colors`, plus `pointCount`,
`sourcePrecision` and `sourceEncoding`. It uses the same PCD > inline array >
base64 precedence and validation as `decodeIfcxPointAttribute`, returning `null`
when no supported attribute is present. It applies no offsets, transforms,
normals or bounds. ASCII PCD and inline numbers retain JavaScript number
precision; binary and compressed PCD retain decoded float64 values. The
`sourcePrecision` is `f32` only when all encoded coordinates are float32
(including `points::base64`); otherwise it is `f64` (also for integer PCD
coordinates decoded as numbers). `sourceEncoding` is `pcd-ascii`, `pcd-binary`,
`pcd-binary_compressed`, `points-array` or `points-base64`. Widening an f32
source does not recover precision already lost by its author.

```ts
import { decodeIfcxPointSource } from '@ifc-lite/pointcloud';

declare const attributes: ReadonlyMap<string, unknown>;
const source = decodeIfcxPointSource(attributes);
if (source) {
  console.log(source.positions, source.sourcePrecision, source.sourceEncoding);
}
```

`DecodedPointChunk.normals` carries source-supplied oriented normals as
row-aligned `nx, ny, nz` float triples when a decoder provides them. PLY
supports complete `nx`/`ny`/`nz` properties in ASCII and binary files and
preserves their values and vertex order exactly. Partial, duplicate, list-valued,
non-finite, and zero normal declarations leave XYZ loadable but set
`normalState: 'invalid'`; consumers decide whether valid normals are required
for their operation.

The canonical PLY streaming source scans headers and bounds in bounded byte
windows, then decodes directly into host-sized, stride-filtered chunks. A
memory-cap probe therefore does not allocate full-file point channels before
downsampling. Streaming PLY headers are limited to 65,536 bytes and files that
exceed that bound are refused with an explicit error.

The renderer (`@ifc-lite/renderer`) uploads decoded chunks (wrapped as
`PointCloudAsset` values) via `Renderer.setPointClouds()` /
`Renderer.addPointClouds()`.

## Streaming decode worker (zero Vite config)

For streaming sources (`.las`, `.laz`, `.ply`, `.pcd`, `.e57`, `.pts`, `.xyz`)
the decoder runs in a dedicated Web Worker so the main thread stays
responsive. The worker is **inlined into the published package** as a
`Blob`-URL — consumers don't need to set `worker.format: 'es'` or add the
package to `optimizeDeps.exclude` in their Vite config.

```ts
import { createDecodeWorkerSource } from '@ifc-lite/pointcloud';

const source = createDecodeWorkerSource({ format: 'las', blob: file });
const info = await source.open();
// drive source.next(maxPoints) → DecodedPointChunk until it returns null
```

Once the layout is known, the XYZ and PTS decoders keep usable points and
warn once if rows are too short or have non-finite coordinates. The warning gives the
number of skipped rows and up to five line numbers, counting from one.
Blank lines, comments, scan counts and intentional sampling do not count
as skipped rows. A file with an initial count can start a new scan after
the declared rows, including damaged rows. A lone integer inside a scan or
in a file without a header counts as a short row.
The worker warns in its console once per opening,
even if it reopens the source to sample the points or change the origin.
`totalPointCount` still counts the points the source will deliver.

PLY chunks retain complete scalar `nx`/`ny`/`nz` channels as raw, row-aligned
`Float32Array` values. `normalState` explicitly distinguishes `supplied`,
`absent`, and `invalid` declarations; consumers must not silently treat an
invalid declaration as an un-oriented scan. Stride sampling and worker
transfer keep each normal with the same position and colour row.

Notes:

- `streamPointCloud` refuses files over 4 GB by default only for formats
  whose source reads the whole file (PCD, PTS, XYZ and LAZ). E57,
  PLY and LAS decode from bounded byte windows, so their peak memory does
  not grow with file size and they have no default ceiling. Pass
  `maxFileSize` to set one for any format.
- A PLY `open()` reads the whole body once for bounds. When the host then
  downsamples or picks a local origin it calls the source's optional
  `reopen()`, which keeps that scan, so the file is read twice in all: one
  scan, one decode. Cancelling during `open()` reaches the worker and stops
  the scan at its next 4 MiB window.
- The inlined worker bundle is lazy-loaded — consumers that only call
  `decodeIfcxPointAttribute` (the non-worker decoder) don't pay the bytes.
- LAZ decoding (`format: 'laz'`) loads `laz-perf`'s wasm through the
  Vite-only `laz-perf/lib/web/laz-perf.wasm?url` asset import. The inlined
  `Blob`-URL worker leaves that import external, so LAZ there fails with a
  runtime error. COPC node decoding uses the same loader in the same
  worker, so a COPC file can open (header and hierarchy) and then fail on
  its first `readNode`. If you need LAZ or COPC from the published package,
  pass a custom `spawn` callback that yields a worker capable of fetching
  the wasm (see `DecodeWorkerOptions.spawn`). `createDecodeWorkerSource`
  and `openCopcWorkerReader` share one decode worker per page, and the first
  call that acquires it picks it: pass your `spawn` to that first call,
  because a `spawn` given later is ignored while the shared worker is alive.
  Sources that decode in process, such as `LasStreamingSource`, do not use it.
- Strict CSPs need `script-src 'self' blob:` to allow the `Blob`-URL
  worker.

## COPC: range-read octree point clouds

A [COPC](https://copc.io) file is a LAZ 1.4 file organised as an octree, so a
viewer can read only the nodes it needs, from a local `File` or over HTTP
Range requests. `openCopcWorkerReader` opens one in the decode worker, loads
the root hierarchy page, and decodes nodes on demand. Detection is by the
`copc`/`info` VLR (`isCopcHeader` on the first `COPC_PROBE_BYTES` bytes), not
by the `.copc.laz` file name.

```ts
import { openCopcWorkerReader } from '@ifc-lite/pointcloud';

declare const file: File;
const reader = await openCopcWorkerReader({ source: { kind: 'blob', blob: file } });
const root = reader.hierarchy.nodes.get('0-0-0-0');
if (root) {
  const chunk = await reader.readNode(root, { stride: 1 });
  console.log(`${chunk.pointCount} points in the root node`);
}
// Deeper hierarchy pages load on demand: reader.loadPage(ref) for any
// ref in reader.hierarchy.pendingPages.
reader.close();
```

For a remote file, pass `{ kind: 'http', url }`. The server must answer
Range requests with `206 Partial Content`; a server that ignores `Range` is
refused rather than downloading the whole file. When CORS hides
`Content-Range`, the size comes from a `HEAD` request and each response is
checked by its exact length. Hierarchy pages come from the file, so the
page walk is iterative with a visited set and page, node and byte budgets;
exceeding a budget is an error, never a silently truncated octree.

## View-dependent level of detail

`selectLod(root, camera, { pointBudget })` picks which octree nodes to show.
It is pure (no renderer, no I/O) and works on any additive octree through the
small `LodNode` interface; `createCopcLodTree` adapts a COPC hierarchy.

- Nodes outside the view frustum are never selected.
- The selected node with the largest projected screen span refines first,
  while its span exceeds `pixelThreshold` (default 96 px) and the selection
  stays within `maxNodes` (default `clamp(pointBudget / 128, 8, 1024)`).
  Parents always precede their children.
- The point budget is water-filled across the selection: each node gets an
  equal share capped by its own point count, and every node carries a
  `stride` hint whose decoded count never exceeds its share.
- Nodes that should refine but whose hierarchy page is not loaded yet are
  listed in `needsChildren`.

`LodPacer` sizes a fast first pass to a time budget (default 200 ms) from a
learned read rate, an asymmetric moving average that drops fast and rises
slowly, with outlier clipping. `shouldReplacePass` swaps what is on screen
only for something better: more points for the same view, or a complete
pass for a newer view.

```ts
import { LodPacer, createCopcLodTree, selectLod, type CopcWorkerReader, type LodCamera } from '@ifc-lite/pointcloud';

declare const reader: CopcWorkerReader;
declare const camera: LodCamera;
// Bounds in the decoded frame; move the camera into it (view-projection x placement).
const tree = createCopcLodTree(reader.hierarchy, reader.file.info, reader.originOffset);
const pacer = new LodPacer();
const [firstPass] = pacer.passBudgets(10_000_000);
if (tree.root) {
  const selection = selectLod(tree.root, camera, { pointBudget: firstPass });
  for (const node of selection.needsChildren) {
    for (const ref of tree.pendingPagesUnder(node)) void reader.loadPage(ref);
  }
}
```

## Local origins for large-coordinate scans

`streamPointCloud({ ..., autoOrigin: true })` chooses a nearby origin before
emitting chunks when `originOffset` is absent. Header bounds choose the centre;
formats without usable bounds probe one point and reopen the original bytes.
The decoder subtracts that origin in float64 before writing float32 positions.
`onOpen(info)` receives the chosen `info.originOffset` in native X/Y/Z source
units, before the first `onChunk`. Compose that offset with your alignment and
manual translation in double precision before sending a final matrix to the
GPU. Explicit `originOffset` takes precedence; the default remains unchanged.
Opening may perform an extra decode pass for formats without header bounds.
A local origin preserves nearby detail but cannot repair a source whose
coordinates were already quantized or an extremely large spatial extent.

`parsePcdHeader(bytes)` reads the bounded PCD header without decoding point data.
The viewer export preflight uses its record count, stride and compression kind
to reject oversized whole-file allocations before starting a reader.

PLY readers preserve a single scalar `uchar`/`uint8` classification property.
Other classification declarations (including float, list and duplicate fields)
remain ignored so optional metadata does not prevent loading legacy geometry.
Malformed ASCII byte-class values become class 0 (unclassified) rather than
rejecting geometry or wrapping into another class. Valid byte classes are unchanged.

## API

See the [docs site](https://ifclite.dev/docs/) for guides and the full API reference.

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
