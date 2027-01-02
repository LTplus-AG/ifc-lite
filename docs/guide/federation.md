# Multi-Model Federation

IFClite supports loading multiple IFC files simultaneously with unified selection, visibility, and spatial hierarchy. This is essential for real-world BIM workflows where architectural, structural, and MEP models are maintained as separate files.

## Draw several files in one scene

Use this pattern to place two or more STEP `.ifc` files into one custom Three.js
scene with Vite. The sections under [Built-in Viewer Federation](#built-in-viewer-federation)
describe the web viewer's own store and UI.

Written for release 20.1.0 (`@ifc-lite/parser` 11.10.0, `@ifc-lite/geometry`
12.1.4, `@ifc-lite/wasm` 20.1.0).

```bash
npm install @ifc-lite/parser @ifc-lite/geometry @ifc-lite/wasm three
npm install -D vite typescript @types/three
mkdir -p public
cp node_modules/@ifc-lite/wasm/pkg/ifc-lite_bg.wasm public/ifc-lite_bg.wasm
```

Reuse `vite.config.ts` from the [Quick Start](quickstart.md#2-or-add-to-existing-project).

```html
<!-- index.html -->
<!doctype html>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<label>Open STEP IFC files <input id="files" type="file" accept=".ifc" multiple></label>
<p id="status" role="status"></p>
<output id="readout"></output>
<main id="viewport"></main>
<script type="module" src="/scene.ts"></script>
```

```typescript
// scene.ts
import * as THREE from 'three';
import { extractGeoreferenceCandidatesOnDemand, mapAxisPair, parseModel, type IfcDataStore } from '@ifc-lite/parser';
import { GeometryProcessor, applySpatialPlacement, resolveSpatialPlacement, type CoordinateInfo, type MeshData, type ModelSpatialReference, type SpatialAffineTransform } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import initWasm from '@ifc-lite/wasm';

const $ = <T extends Element>(s: string) => document.querySelector<T>(s)!;
const [filesInput, statusLine, readout, host] = [$<HTMLInputElement>('#files'), $<HTMLElement>('#status'), $<HTMLElement>('#readout'), $<HTMLElement>('#viewport')];
const wasm = new URL('/ifc-lite_bg.wasm', location.href).href;
const omit = new Set(['IFCSPACE', 'IFCSPATIALZONE', 'IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCVIRTUALELEMENT']);
const norm = (s?: string) => (s ?? '').trim().toUpperCase();

type Mapped = { kind: 'mapped'; epsg: string; vdatum: string; opt: string[]; ctxAuto: boolean; ref: ModelSpatialReference };
type Frame = { kind: 'local' } | Mapped;
type Loaded = { fileKey: string; store: IfcDataStore; frame: Frame; info: CoordinateInfo; meshes: MeshData[] };
type PartMeta = { fileKey: string; expressId: number; ifcType: string; storeyLabel: string };
let active: AbortController | undefined, renderer: THREE.WebGLRenderer | undefined, root: THREE.Group | undefined;

function clear(message: string): void {
  active?.abort(); active = undefined;
  for (const child of root?.children ?? []) {
    const mesh = child as THREE.Mesh; mesh.geometry?.dispose();
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m?.dispose();
  }
  root = undefined; renderer?.dispose(); renderer = undefined;
  host.replaceChildren(); readout.textContent = ''; statusLine.textContent = message;
}
window.addEventListener('pagehide', () => clear(''));
filesInput.onchange = () => { const picked = Array.from(filesInput.files ?? []); filesInput.value = ''; if (picked.length) void loadScene(picked); };

function readFrame(fileKey: string, store: IfcDataStore): Frame {
  if ((store.entityIndex.byType.get('IFCPROJECT') ?? []).length !== 1) throw new Error(fileKey + ': need one IfcProject');
  const unit = store.lengthUnitScale;
  if (store.lengthUnitUnknown || store.lengthUnitSource !== 'declared' || typeof unit !== 'number' || !Number.isFinite(unit) || unit <= 0) throw new Error(fileKey + ': declared length unit required');
  const c = extractGeoreferenceCandidatesOnDemand(store);
  if (!c) throw new Error(fileKey + ': could not inspect georeferencing');
  if (!c.counts.mapConversion && !c.counts.rigidOperation && !c.counts.projectedCRS && !c.counts.geographicCRS && !c.ePSetMapConversion) return { kind: 'local' };
  if (c.counts.mapConversion !== 1 || c.counts.rigidOperation !== 0 || c.ePSetMapConversion || c.mapConversions.length !== 1) throw new Error(fileKey + ': need one native IfcMapConversion with no competing operation');
  const { conversion: mc, targetCRS: crs } = c.mapConversions[0];
  const srcType = store.entityIndex.byId.get(mc.sourceCRS)?.type.toUpperCase();
  if (!crs || crs.kind === 'geographic' || crs.id !== mc.targetCRS || (srcType !== 'IFCGEOMETRICREPRESENTATIONCONTEXT' && srcType !== 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT')) throw new Error(fileKey + ': missing TargetCRS or SourceCRS');
  const epsg = norm(crs.name), vdatum = norm(crs.verticalDatum), mapScale = crs.mapUnitScale ?? unit;
  if (mc.unstated?.length || mc.zeroFactors?.length || c.entities.projectLengthUnitScale === null ||
      (mc.xAxisAbscissa === undefined) !== (mc.xAxisOrdinate === undefined) ||
      [mc.scale, mc.factorX, mc.factorY, mc.factorZ].some(v => v !== undefined && (!Number.isFinite(v) || v <= 0)) ||
      crs.mapUnitResolved === false || !Number.isFinite(mapScale) || mapScale <= 0 || !/^EPSG:\d+$/.test(epsg)) {
    throw new Error(fileKey + ': invalid IfcMapConversion, EPSG code, or map unit');
  }
  const topCtx = store.entityIndex.byType.get('IFCGEOMETRICREPRESENTATIONCONTEXT') ?? [];
  const [ax, ay] = mapAxisPair(mc.xAxisAbscissa, mc.xAxisOrdinate), s = (mc.scale ?? 1) * mapScale / unit;
  const ref: ModelSpatialReference = {
    source: { horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'up', 'south'] },
    horizontal: { id: epsg }, ...(vdatum ? { vertical: { id: vdatum } } : {}), confidence: vdatum ? 'declared' : 'assumed',
    localToProjected: {
      kind: 'local-projected-affine', eastings: mc.eastings * mapScale, northings: mc.northings * mapScale, orthogonalHeight: mc.orthogonalHeight * mapScale,
      xAxisAbscissa: ax, xAxisOrdinate: ay, scaleX: s * (mc.factorX ?? 1), scaleY: s * (mc.factorY ?? 1), scaleZ: s * (mc.factorZ ?? 1),
    },
  };
  return { kind: 'mapped', epsg, vdatum, opt: [norm(crs.geodeticDatum), norm(crs.mapProjection), norm(crs.mapZone), norm(crs.wellKnownText)], ctxAuto: topCtx.length === 1 && topCtx[0] === mc.sourceCRS, ref };
}

async function loadScene(files: File[]): Promise<void> {
  clear('Reading ' + files.length + ' file(s)');
  active = new AbortController();
  const { signal } = active;
  let engine: GeometryProcessor | undefined;
  try {
    await initWasm({ module_or_path: wasm }); signal.throwIfAborted();
    engine = new GeometryProcessor({ enableInstancing: false });
    await engine.init(); signal.throwIfAborted();

    const loaded: Loaded[] = [];
    for (let i = 0; i < files.length; i++) {
      const fileKey = (i + 1) + ':' + files[i].name;
      const bytes = new Uint8Array(await files[i].arrayBuffer()); signal.throwIfAborted();
      if (bytes[0] === 80 && bytes[1] === 75) throw new Error(fileKey + ': unzip the IFC first');
      const { store, report } = await parseModel(bytes, { label: fileKey }); signal.throwIfAborted();
      if (report.completeness !== 'complete') throw new Error(fileKey + ': incomplete or unknown scan');
      const frame = readFrame(fileKey, store), meshes: MeshData[] = [];
      let info: CoordinateInfo | undefined;
      for await (const ev of engine.processAdaptive(bytes, { signal, wasmUrls: { wasm } })) {
        signal.throwIfAborted();
        if (ev.type === 'unitRefused') throw new Error(fileKey + ': unusable length unit');
        if (ev.type === 'batch') {
          for (const m of ev.meshes) if (isPlacedGeometryClass(geometryClassOf(m)) && !omit.has((m.ifcType || store.entities.getTypeName(m.expressId)).toUpperCase())) meshes.push(m);
        } else if (ev.type === 'complete') {
          if (ev.skippedHungElements) throw new Error(fileKey + ': skipped elements');
          if (ev.diagnostics) console.warn(fileKey, ev.diagnostics);
          info = ev.coordinateInfo;
        }
      }
      signal.throwIfAborted();
      if (!info || !meshes.length) throw new Error(fileKey + ': no placed building geometry');
      loaded.push({ fileKey, store, frame, info, meshes });
    }

    const first = loaded[0].frame, baseOffset = totalYupOffset(loaded[0].info);
    let assumeHeight = false;
    if (loaded.some(f => f.frame.kind !== first.kind)) throw new Error('Cannot mix georeferenced and local files');
    if (first.kind === 'local') {
      if (loaded.length > 1 && !confirm('Confirm these files share origin, axes and height:\n' + loaded.map(f => f.fileKey).join('\n'))) throw new Error('Shared local frame not confirmed');
    } else {
      const mapped = loaded.map(f => {
        if (f.frame.kind !== 'mapped' || f.frame.epsg !== first.epsg) throw new Error(f.fileKey + ': EPSG code differs');
        return f.frame;
      });
      if (first.opt.some((_, i) => new Set(mapped.map(m => m.opt[i]).filter(Boolean)).size > 1)) throw new Error('CRS details contradict each other');
      if (new Set(mapped.map(m => m.vdatum).filter(Boolean)).size > 1) throw new Error('Vertical datums contradict each other');
      const askCtx = loaded.filter(f => f.frame.kind === 'mapped' && !f.frame.ctxAuto).map(f => f.fileKey);
      if (askCtx.length && !confirm('Confirm the map conversion covers the displayed geometry in:\n' + askCtx.join('\n'))) throw new Error('Context coverage not confirmed');
      if (mapped.some(m => !m.vdatum)) {
        if (loaded.length > 1 && !confirm('Missing VerticalDatum. Confirm these files share one height reference:\n' + loaded.map(f => f.fileKey).join('\n'))) throw new Error('Shared height reference not confirmed');
        assumeHeight = true;
      }
    }
    const transforms: SpatialAffineTransform[] = loaded.map(f => {
      const off = totalYupOffset(f.info);
      if (first.kind === 'local') return { m00: 1, m01: 0, m02: 0, tx: off.x - baseOffset.x, m10: 0, m11: 1, m12: 0, ty: off.y - baseOffset.y, m20: 0, m21: 0, m22: 1, tz: off.z - baseOffset.z };
      const res = resolveSpatialPlacement((f.frame as Mapped).ref, first.ref, { sourceFrameOffset: off, targetFrameOffset: baseOffset, unknownVertical: assumeHeight ? 'assume-compatible' : 'refuse' });
      if (res.ok === false) throw new Error(f.fileKey + ': ' + res.refusal);
      return res.placement.sourceToFederation;
    });

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(800, 600); renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.append(renderer.domElement);
    const scene = new THREE.Scene(), sun = new THREE.DirectionalLight(0xffffff, 0.8);
    sun.position.set(1, 2, 1); scene.add(new THREE.AmbientLight(0xffffff, 0.7), sun);
    root = new THREE.Group(); scene.add(root);

    loaded.forEach((f, fi) => {
      const tx = transforms[fi], hier = f.store.spatialHierarchy;
      for (const m of f.meshes) {
        const [ox, oy, oz] = m.origin ?? [0, 0, 0], pos = new Float32Array(m.positions.length);
        for (let j = 0; j < m.positions.length; j += 3) {
          const [x, y, z] = applySpatialPlacement(tx, m.positions[j] + ox, m.positions[j + 1] + oy, m.positions[j + 2] + oz);
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new Error(f.fileKey + ': non-finite vertex');
          pos[j] = x; pos[j + 1] = y; pos[j + 2] = z;
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geom.setIndex(new THREE.BufferAttribute(m.indices, 1)); geom.computeVertexNormals();
        const [r, g, b, a] = m.color;
        const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace), opacity: a, transparent: a < 1, depthWrite: a >= 1, side: THREE.DoubleSide });
        const sid = hier?.elementToStorey.get(m.expressId), mesh = new THREE.Mesh(geom, mat);
        mesh.userData = { fileKey: f.fileKey, expressId: m.expressId, ifcType: m.ifcType || f.store.entities.getTypeName(m.expressId),
          storeyLabel: sid === undefined ? 'Unknown storey' : '#' + sid + ' ' + (f.store.entities.getName(sid) || '(unnamed)') } satisfies PartMeta;
        root!.add(mesh);
      }
    });

    const box = new THREE.Box3().setFromObject(root), center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    const dist = Math.max(size.x, size.y, size.z, 1) * 1.5;
    const camera = new THREE.PerspectiveCamera(45, 800 / 600, Math.max(dist / 1000, 0.01), dist * 20);
    camera.position.set(center.x + dist, center.y + dist * 0.7, center.z + dist); camera.lookAt(center);
    renderer.render(scene, camera);

    const ray = new THREE.Raycaster();
    renderer.domElement.onclick = (e: MouseEvent) => {
      if (!root) return;
      const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
      if (!r.width || !r.height) return;
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      for (const item of ray.intersectObjects(root.children, true)) {
        if (!item.object.visible) continue;
        const meta = (item.object as THREE.Mesh).userData as PartMeta;
        readout.textContent = meta.fileKey + ' #' + meta.expressId + ' ' + meta.ifcType + ' · ' + meta.storeyLabel;
        return;
      }
      readout.textContent = 'No hit';
    };
    statusLine.textContent = loaded.length === 1 && first.kind === 'local' ? '1 local file drawn. Some parts may be missing.'
      : loaded.length + ' files placed by ' + (first.kind === 'mapped' ? 'matching EPSG declarations' : 'confirmed shared local frame') + '. Some parts may be missing.';
  } catch (error) { if (!signal.aborted) clear('Refused scene — ' + String(error)); } finally { engine?.dispose(); }
}
```

Run `npx vite`.

### What the example checks

**Alignment:** automatic mapped placement runs only when every file has one native `IfcMapConversion` (no competing operation), an existing `TargetCRS`, the same `EPSG:<digits>` code, no contradicting optional CRS fields or vertical datums, and a single top-level `IfcGeometricRepresentationContext` matching `SourceCRS`. Multiple contexts or a missing `VerticalDatum` ask once before continuing; contradicting datums refuse. Local files ignore `IfcSite` lat/lon and ask per selection.

**Coordinates and cleanup:** `resolveSpatialPlacement`, `applySpatialPlacement`, and `totalYupOffset` compute placement in double precision before storing `Float32Array` positions in file 1's render frame. Parts keep `fileKey + expressId`, storeys keep their ID (not elevation), and `renderer`/`root` are assigned before allocating meshes so failures dispose staged GPU objects.

**Limits:** declarations do not prove survey accuracy, some parts may still fail to mesh, and a WebGL draw call does not prove upload success. Different EPSG codes, `IfcRigidOperation`, and `ePSet_MapConversion` are refused — reproject files to one CRS first.

### Optional: hide doors

The three optional functions below go into `scene.ts`; merge their imports with the ones at the top and add `expandTypes` to the import from `@ifc-lite/parser`. In `loadScene`, right after `const first = …`, add the lines you need:

<!-- docs-check: skip -->
```typescript
const doorTypes = new Map(loaded.map(f => [f.fileKey, new Set(expandTypes(['IfcDoor'], f.store.schemaVersion))]));
const targetRef = first.kind === 'mapped' ? first.ref : null;
let cutY: number | null = null;
```

Call `applyDoorFilter` once after loading and whenever your checkbox changes:

```typescript
import * as THREE from 'three';

function applyDoorFilter(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera,
  root: THREE.Group, hide: boolean, doorTypes: Map<string, Set<string>>, readout: HTMLElement,
): void {
  for (const child of root.children) {
    const meta = child.userData as { fileKey: string; ifcType: string };
    child.visible = !(hide && doorTypes.get(meta.fileKey)?.has(meta.ifcType.toUpperCase()));
  }
  readout.textContent = '';
  renderer.render(scene, camera);
}
```

### Optional: clip by elevation

Call `setHorizontalClip` on input change and store the returned `cutY`. In `onclick`, skip hits where `cutY !== null && item.point.y > cutY + 1e-4`:

```typescript
import * as THREE from 'three';
import { projectedToLocalViewer, type ModelSpatialReference, type SpatialFrameOffset } from '@ifc-lite/geometry';

function setHorizontalClip(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, root: THREE.Group,
  clipZ: number | null, targetRef: ModelSpatialReference | null, baseOffset: SpatialFrameOffset, readout: HTMLElement,
): number | null {
  let cutY: number | null = null;
  if (clipZ !== null && Number.isFinite(clipZ)) {
    cutY = targetRef?.localToProjected
      ? (projectedToLocalViewer(targetRef, [targetRef.localToProjected.eastings, targetRef.localToProjected.northings, clipZ], baseOffset)?.[1] ?? null)
      : clipZ - baseOffset.y;
  }
  renderer.localClippingEnabled = cutY !== null;
  const planes = cutY === null ? [] : [new THREE.Plane(new THREE.Vector3(0, -1, 0), cutY)];
  for (const child of root.children) {
    const mat = (child as THREE.Mesh).material;
    for (const m of Array.isArray(mat) ? mat : [mat]) m.clippingPlanes = planes;
  }
  readout.textContent = '';
  renderer.render(scene, camera);
  return cutY;
}
```

### Optional: snap to vertices

In `onclick`, after the checks for hidden and clipped parts, call `snapWorldMetres(item, cutY, targetRef, loaded[0].info)`. Always pass file 1's information, also for a hit in another file. It returns `null` if the hit has no triangle face or no vertex survives `cutY` (note: `spatialHierarchy.storeyElevations` are local metres before map conversion):

```typescript
import * as THREE from 'three';
import { localViewerToProjected, type CoordinateInfo, type ModelSpatialReference } from '@ifc-lite/geometry';
import { renderFrameWorldOffset, totalYupOffset, viewerToIfcAxes } from '@ifc-lite/geometry/world-frame';

function snapWorldMetres(
  hit: { object: THREE.Object3D; point: THREE.Vector3; face?: { a: number; b: number; c: number } | null },
  cutY: number | null, targetRef: ModelSpatialReference | null, baseInfo: CoordinateInfo,
): readonly [number, number, number] | null {
  if (!hit.face) return null;
  const pos = (hit.object as THREE.Mesh).geometry.getAttribute('position');
  let best = Infinity, sx = 0, sy = 0, sz = 0;
  for (const vi of [hit.face.a, hit.face.b, hit.face.c]) {
    const vx = pos.getX(vi), vy = pos.getY(vi), vz = pos.getZ(vi);
    if (cutY !== null && vy > cutY + 1e-4) continue;
    const d = Math.hypot(vx - hit.point.x, vy - hit.point.y, vz - hit.point.z);
    if (d < best) { best = d; sx = vx; sy = vy; sz = vz; }
  }
  if (!Number.isFinite(best)) return null;
  if (targetRef) return localViewerToProjected(targetRef, [sx, sy, sz], totalYupOffset(baseInfo));
  const ifc = viewerToIfcAxes({ x: sx, y: sy, z: sz }), off = renderFrameWorldOffset(baseInfo);
  return [ifc.x + off.x, ifc.y + off.y, ifc.z + off.z];
}
```

## Built-in Viewer Federation

The sections below describe how the IFClite web viewer manages federated IDs, RTC frames, placement UI and IFCX stacks internally.

### How It Works

Each loaded model is assigned a unique **ID offset** so that entity IDs never collide across models. The `FederationRegistry` manages these offsets automatically.

Each model's range also reserves 1,000,000 IDs of overlay headroom for
entities created by edits after load. The next model starts after that
headroom:

```
Model A: expressIds 1-5000    -> globalIds 1-5000                  (offset: 0)
Model B: expressIds 1-3000    -> globalIds 1,005,002-1,008,001     (offset: 1,005,001)
Model C: expressIds 1-2000    -> globalIds 2,008,003-2,010,002     (offset: 2,008,002)
```

### Server properties and authored IDs

Server-loaded geometry can arrive before its properties. `FederationRegistry.extendModel(modelId, maxExpressId, firstRetainedExpressId = 0)` publishes additional source IDs without moving the offset and returns the published ownership bound. Pass `view.getCreatedExpressIdBounds().lowest` as the first retained creation. These bounds count only entities the overlay created: live, forgotten (created then deleted), and stashed/undoable creations. Source-entity deletions and source-only allocator floors never block growth. Growth is refused if a retained creation overlaps the registered or incoming source range, or if the range is partly published or already carries published overlay ownership. When another reservation follows, source growth stops at the model's overlay headroom; source IDs beyond that bound remain unresolvable.

Retained creations above the new source maximum remain unpublished. If a reload leaves a gap before the first retained creation, the registry publishes that gap as reserved-unused ownership in the same notification as source growth. For example, reload with source max `990` and retained creations `1001..1005` publishes ownership through `1000`, so those creations can subsequently publish contiguously. The returned ownership bound includes the gap; it does not imply source entities exist there. Gap IDs cannot be allocated again. Registration accepts the first retained ID as the optional third argument to `registerModel`; the viewer supplies it from any retained mutation view. Fresh registration and progressive LandXML finalization use the same gap check. If the loaded source overlaps retained creations, the viewer discards those retained edits with a console warning on reload and on the first server hydration, since they would otherwise shadow source entities with the same IDs on read and export. A server re-hydration refuses overlapping creations before changing ownership, keeping the edits made against the loaded source. If the first retained ID cannot fit in overlay headroom or the safe global ID limit, the source still loads (clamped when necessary), the creations remain unpublishable, and editing stays blocked with `id-space-exhausted`. Refreshing a reserved gap is idempotent until an overlay is actually published. Existing stores and edits survive a refused refresh. This preserves retained IDs without aliasing another model or publishing a creation prematurely.

Use `hasOverlayCapacity(modelId, nextLocalId, count = 1)` before allocation, with the allocator's actual next ID and batch size. Earlier authored entities may still await lazy publication, so this query permits a gap between published ownership and the next allocation. Every model, including the newest reservation, stops at its reserved overlay headroom or global ID 2,000,000,000, whichever comes first. `subscribe(listener)` observes reservation and ownership changes; the listener receives the changed model ID, or `undefined` for a registry reset. The viewer uses these notifications and allocator callbacks to keep its reactive `hasOverlayCapacity` field current.

Use `canPublishOverlayFrom(modelId, firstLocalId, count = 1)` for the **next contiguous publication**, starting immediately after the published end. It is not an edit-permission check: after one lazy `addEntity`, the allocator has advanced while publication has not. `publishOverlayRange` and `previewOverlayGlobalId` validate this same predicate and throw `OverlayIdSpaceExhaustedError` with reason `id-space-exhausted` for capacity refusal; a contiguity error takes precedence. Queries and previews never publish ownership. Unknown models return `false`; callers handle the unregistered single-model fallback themselves.

`highestExistingExpressId(store)` reads the compact index maximum and deferred IDs without scanning redundant entity columns. In `packages/parser/src/columnar-parser.ts`, every table row comes from the prepared primary reference buckets; `columnar-entity-preparation.ts` excludes only property atoms into the separate deferred index. In `apps/viewer/src/utils/serverEntityTable.ts`, the same loop writes each table ID and adds it to the compact index. Transport/cache restoration preserves those paired columns. Therefore compact-store entity tables cannot raise the source maximum; map/indexless IFCX and collaboration stores still require the table scan.

The viewer constructs every allocating model view with an allocation floor above both `highestExistingExpressId(store)` from `@ifc-lite/mutations` and the registry's published ownership. A view retains its own allocator watermark, including deleted entities; clearing it still respects permanent published ownership. Hydration commits source data, ownership bounds and capacity together. Read-only facades do not configure an allocator. Full model clear drops unchanged views and their cached editors, while retaining pending edits for reload. Properties loading or initial failure also blocks authoring to prevent collisions with incoming source entities. A refresh failure before ownership changes (including network, decode and registry refusal) keeps the previous properties store and restores its previous settled run directly in one store commit. A superseded running record settles to idle, preserving loaded-store permission without claiming success. Failure without a previous store, or an error after ownership may have changed, fails the properties run and blocks editing. Success settles only after the model update and deferred capacity refreshers finish. Run-slot explicitly separates the failed activity row from the restored record through `lease.fail(error, { record })`; the activity tray retains the failure detail. The exported `ModelRange` type is unchanged.

## Coordinates in a Federation

Federated models share one **RTC frame** so their meshes align pixel-for-pixel
instead of each model floating in its own re-based origin (see [Geometry
Guide → Coordinate Handling](geometry.md#coordinate-handling) for what an RTC
offset is and why the mesher applies one). One rule decides which frame that
is, and it does not depend on load order:

- **The anchor is the earliest-loaded model that has a `wasmRtcOffset`.**
  Models without one (small, near-origin coordinates) are skipped. If no model
  has one, every model is in the raw frame and there is nothing to share.
- **At load**, the viewer passes that anchor to the new model as
  `sharedRtcOffset`, so it is meshed against it
  (`apps/viewer/src/hooks/useIfcFederation.ts`, `chooseSharedRtcOffset` in
  `@ifc-lite/geometry/world-frame`).
- **After every federated load settles**, the viewer converges every other
  loaded model onto the anchor (`apps/viewer/src/hooks/ingest/federationRtcRebase.ts`,
  `convergeGeometryOntoRtcAnchor` in `@ifc-lite/geometry/rtc-rebase`). This is
  what covers a near-origin model loaded *before* the first anchored one, and
  loads that overlap and finish in either order. The move is a translation of
  each mesh's double-precision `origin` plus the model's `coordinateInfo`
  (`wasmRtcOffset`, `wasmRtcFrame`, `originalBounds`, `shiftedBounds`); the
  float32 vertex `positions` are never touched, so no precision is lost at
  map-coordinate magnitudes. A model's `coordinateInfo` can therefore change
  after it has loaded: read it when you need it rather than caching it.
- **The frame reported to consumers.** `federationFrameInfo`
  (`@ifc-lite/geometry/world-frame`) applies the same rule: the
  `coordinateInfo` of the earliest-loaded model with a `wasmRtcOffset`, or,
  when no model has one, of the earliest-loaded model with any
  `coordinateInfo`. `renderFrameWorldOffset`, BCF viewpoint export and the
  other world-coordinate readouts use it as the federation's frame.

For every model that can be converged (see the two exceptions below),
loading a near-origin model and a georeferenced model in either order gives
the same scene and the same reported frame. A model that is still streaming
does not define the reported frame until its load settles.

Two kinds of model stay outside the shared frame:

- **Point clouds** (LAS/LAZ and the other scan formats) are never meshed
  against an RTC anchor in any load order. A compatible georeference aligns
  them to the IFC; otherwise their native coordinates are displayed relative
  to the shared render origin. Turning alignment off uses that same origin.
  Their placement updates when an IFC changes the render frame, including
  when a scan loads before the IFC or the anchor is removed.
- **Models with GPU-instanced geometry** cannot be moved after load, because
  their instance transforms live in renderer-owned buffers. If such a model is
  not already on the anchor, the viewer leaves it where it is, names it in a
  warning toast, and still converges every other model. Load the
  georeferenced model first to avoid this.

### IFC models with an unknown height system

Geographic placement requires compatible horizontal and vertical references.
Matching horizontal EPSG codes, map conversions, project IDs, or revision names
alone do not establish that two files share a vertical datum. IFC files that
omit `IfcProjectedCRS.VerticalDatum` therefore remain unaligned by default.
This includes the bundled comparison revisions: their authored declarations
are preserved.

If you know the models and anchor use the same height system, open **Settings →
General → IFC federation** and enable **Assume IFC models share a height system**
before loading the second model. For an already loaded federation, use
**Re-align** after changing the setting (see below). This saved browser preference
applies to IFC placements only; LandXML keeps its separate choices and scan
placement is unchanged. Turning the setting off restores refusal on the next
load or re-alignment; it does not move an existing placement immediately.

The viewer still applies the complete map conversion, units, rotation, scale,
and render-origin transform. Equal placements leave vertices unchanged;
different placements move into the anchor's frame. An **Assumed height system**
notice in the model's metadata identifies placements that needed this choice.
No vertical CRS is added to the source or exported IFC. Different declared
vertical datums, invalid transforms, and unavailable reprojections still fail.
Unrecognized datum names remain authored identifiers, without an invented EPSG
code. Two different explicit declarations that cannot be reconciled are refused
even with the setting enabled; they may require corrected source metadata.
Equal unresolved names still need your explicit choice, and the notice says an
authored datum could not be resolved rather than claiming it is missing.
A wrong assumption can place a model too high or too low by the difference
between the height systems; verify survey control before enabling it.

### Choosing the georeference anchor

With two or more models loaded, click a model row in the hierarchy to open its
metadata. The Georeferencing section shows the model's alignment status:
**Federation anchor**, **Aligned (same CRS)**, **Reprojected to anchor CRS**,
**Aligned (identity)**, **Alignment failed** or **Not aligned**. By default the
anchor is the earliest-loaded model with a usable map conversion and CRS.
**Make anchor** pins another model as the anchor, and **Unpin** returns to the
default. Pinning moves nothing by itself: choose **Re-align**. This restores the
anchor's original frame and realigns the other models that have geometry and
usable georeferencing.

Repeated parts that the viewer draws from one shared shape (GPU instancing) move
with the rest of their model. Each occurrence keeps one transform. Between two
different coordinate systems that transform approximates the reprojection at the
centre of the part, and it is used only where the difference over the part is
estimated to stay below 1 mm. The estimate covers the bend of the projection over
the whole part, not only at its corners. An element with a larger part is meshed again and drawn as an
ordinary mesh, whose vertices are reprojected one by one. That needs the source
file: where it is not available, as for a model from a processing server, the
part keeps its one transform.

### Global vs Local IDs

- **Local expressId**: The original ID within a single IFC file (e.g., `#42`)
- **Global ID**: `expressId + model.idOffset` - unique across all loaded models
- **EntityRef**: `{ modelId: string, expressId: number }` - unambiguous reference to any entity

```typescript
import { federationRegistry } from '@ifc-lite/renderer';

// Convert local to global
const globalId = federationRegistry.toGlobalId('arch-model', expressId);

// Convert global to local
const lookup = federationRegistry.fromGlobalId(globalId);
// { modelId: 'arch-model', expressId: 42 }
```

### Ids Carried on Geometry

`MeshData.expressId` is not the only id a mesh carries, and every id that is
resolved through the registry must be in the same space. When the viewer loads a
federated model it re-homes the mesh's `geometryItemId` (the
`IfcRepresentationItem` the mesh was tessellated from, see the
[Geometry Guide](geometry.md)) by the same `idOffset` as `expressId`, on the flat
path and on the instanced shards alike. So a `geometryItemId` you read off a
loaded mesh is a **global id**: pass it to `fromGlobalId` like any other, and
subtract the offset before comparing it to raw ids in the source file.

This matters more than it looks. Resolution back to a model is **range-based**:
`fromGlobalId` and `getModelForGlobalId` ask which model's id range contains the
number. A raw, unshifted item id from a model loaded at offset 1,000,000 is a
small number, so it lands inside the *primary* model's range: it does not miss
and it does not throw, it resolves to a real entity in the wrong model. Absence
stays absence, though: a mesh with no item id still has none after the shift.

`MeshData.materialId` is re-homed by the same offset (#3525), so `expressId`,
`textureRef.textureId`, `geometryItemId` and `materialId` on a loaded flat mesh
are all global ids. An absent `materialId` stays absent.

## Loading Multiple Models

In the viewer, drop multiple IFC files or load them sequentially. Each model appears as a collapsible group in the hierarchy panel.

When a model reopens with edits to source entities, its new federation
reservation leaves room for the existing allocator when the global ID limit
permits. New entities receive fresh IDs even if the replacement file has
fewer source entities.

### Programmatic Usage

For a custom read-only app, `FederationRegistry` only keeps entity IDs separate
inside `@ifc-lite/renderer` (in the viewer app, use `resolveEntityRef` so
overlay-created IDs resolve too); it does not align coordinates. For multi-file
placement, follow [Draw several files in one scene](#draw-several-files-in-one-scene).
Load both files into `archBuffer` and `structBuffer`, and replace 42 with an ID
from the structural model: the registry maps ID ranges and doesn't check that an
entity exists.

```typescript
import { parseModel } from '@ifc-lite/parser';
import { highestExistingExpressId } from '@ifc-lite/mutations';
import { federationRegistry } from '@ifc-lite/renderer';

const { store: archStore, report: archReport } = await parseModel(archBuffer);
if (archReport.completeness !== 'complete') throw new Error('Incomplete arch scan');
federationRegistry.registerModel('arch', highestExistingExpressId(archStore));

const { store: structStore, report: structReport } = await parseModel(structBuffer);
if (structReport.completeness !== 'complete') throw new Error('Incomplete struct scan');
federationRegistry.registerModel('struct', highestExistingExpressId(structStore));

const globalId = federationRegistry.toGlobalId('struct', 42);
const lookup = federationRegistry.fromGlobalId(globalId);
if (lookup) console.log(`Model: ${lookup.modelId}, Express ID: ${lookup.expressId}`);
```

## Unified Interactions

When multiple models are loaded:

- **Selection** works across all models - clicking any entity in any model selects it
- **Visibility** can be toggled per-model or per-entity across models
- **Spatial hierarchy** shows all models as top-level groups, expandable to their internal structure
- **Properties panel** shows properties for the selected entity regardless of which model it belongs to
- **Section planes** cut through all visible models simultaneously
- **Measurements** can span across models

## Model Management

The viewer provides controls for each loaded model in the hierarchy's
**Models** section:

| Action | Description |
|--------|-------------|
| **Hide model / Show model** | Show/hide an entire model |
| **Click the model row** | Expand or collapse the model's tree and show its metadata (statistics, georeferencing, federation anchor) in the properties panel |
| **Reposition model** | Open the Placement panel for this model (see below) |
| **Edit model tags** | Assign organisation-only tags. **By tag** groups the rows; a tag chip filters the list, and **Isolate matching models** hides every other model |
| **Sync from source** | Reload a model opened from a [cloud source](cloud-sources.md) |
| **Remove** | Unload a model. Its ID range is retired, not reused, so stale selections and undo entries cannot point at a later model |

The display name defaults to the file name. Selecting rows that all belong to one model
makes it the active model, which single-model tools use as their default target.

## Repositioning models and pointclouds

![Reposition panel aligning an orange diagnostic pointcloud with an Archicad IFC model](../assets/model-reposition.png)

Open **Home → Reposition**, the model's hierarchy action, or the command
palette's **Reposition models** command. They open the **Local** tab of the
**Placement** panel. IFC models, embedded pointclouds and streamed
scans use the same workspace translation. Either upload order is supported.
Select one or several moving models and choose a fixed reference model.

1. For a large mismatch, use **Frame moving**, **Frame reference** or **Frame
   both** to locate the data. **Move near reference** brings the first selected
   model's bounds centre to the reference centre; it is an approximate preview.
2. Pick a source point on the moving model and a target point on the reference.
   Snapping uses mesh vertices, edges and faces, and actual scan points. The
   highlighted point and live dimensions show the proposed displacement.
3. Refine with X/Y/Z or XY/XZ/YZ constraints, the axis and plane handles, or
   typed values. Numbers accept a decimal dot or comma, scientific notation,
   and `mm`, `cm`, `m`, `km`, `in` and `ft`; bare numbers mean metres. Workspace
   coordinates use engineering axes with Z as elevation.
4. **Move by ΔX / ΔY / ΔZ** enters a displacement from the committed position.
   **Set source point X / Y / Z** sets the picked point's destination in the
   workspace frame. A signed distance follows the constrained axis or current
   move direction. Hold Shift during point picking for orthogonal movement.
   Choose X/Y/Z and use ↑/↓ for the configured nudge increment.
5. **Apply** creates one undo operation for the whole group. Escape or Cancel
   discards the preview. Enter in a numeric field previews its value; Enter
   with focus in the viewport applies. Focused buttons keep their normal keyboard
   activation. **Reset placement** returns selected models to
   their automatically aligned positions. Locks prevent starting new moves;
   undo restores positions without changing subsequent lock settings.

### Rotating a model

**Rotate** turns the selected models about the workspace **vertical axis only**
— the heading change that seats a building on a site. Tilting a model out of
plumb is not offered.

- **Heading** is an absolute angle in degrees, positive counter-clockwise seen
  from above, wrapped to (-180°, 180°]. Re-entering it always turns the model
  once from its original geometry, so an angle can be edited without
  compounding, and `0` restores the model exactly.
- **Pivot X / Y** is the workspace point the axis passes through, in metres —
  one point for every selected model, whatever their translations. It defaults
  to the model's bounds centre and is shown, never implied; elevation does not
  affect a vertical-axis turn. Once a model has a heading it keeps the pivot it
  was given until you change it.
- The rotation is applied to the model **before** the translation above, so the
  pivot is stored in each model's own frame and moves with the model when it is
  moved afterwards. Rotating and then moving is not the same arrangement as
  moving and then rotating.
- Rotating creates one undo entry for the whole selection on the same stack as
  moves, and rides **Undo placement** / **Redo placement** and **Reset
  placement** with them. Locked models refuse to rotate.
- Models with GPU-instanced geometry (repeated elements the viewer draws as
  instances, such as doors, windows or columns) rotate too: the instanced
  occurrences turn about the same axis as the model's flat geometry, from the
  renderer's own instance data. Pointclouds cannot be rotated — they are
  renderer handles that carry a translation but no heading. Gaussian captures
cannot be rotated either. Models still in
  `pending` or `streaming-geometry` whose kind is not known yet (no geometry,
  no instanced shard, no pointcloud handle) are refused too, until it is. In
  both cases the panel says why, a selection containing one is refused as a
  whole, and a placement manifest that would give such a model a heading is
  not imported.

Unlike a move, a rotation has no drag preview: it rewrites the model's geometry,
which is what keeps rendering, picking, bounds, spatial queries and graphical
exports reading one set of coordinates rather than each applying the angle for
itself. Large models therefore take a moment to turn.

### Two-point align

**Two-point align** sets a heading and a move in one step, like CAD ALIGN.
Choose a reference model first. Pick A on the moving models, then its match
A′ on the reference; repeat for B and B′. The rotation is about the vertical
axis through A, and A lands on A′. The readout shows the rotation, the move
and how far B lands from B′. It warns when the plan lengths |AB| and |A′B′|
differ, which can mean different units or scale. Nothing moves until
**Apply alignment**, which is one undo step for every moving model. **Copy
transformation** copies the result. A and B (or A′ and B′) at the same plan
position are refused.

Manual placement composes with automatic georeference alignment. It does not
edit `IfcLocalPlacement`, map conversion, source geometry or scan files.
Re-aligning the federation cancels picked anchors, preserves manual translations
as literal workspace vectors, and re-applies model rotations on top of the new
alignment. The RTC convergence described at the top of this page moves a model
into the shared frame without re-running a rotation: a heading and that
translation commute, so the turned geometry is already correct. What does follow
the model is the **pivot** — it names a workspace point rather than a distance,
so it is re-expressed in the new frame, and the number shown in the panel can
change when a georeferenced model joins the federation. Pointcloud handles
follow the workspace translation but are not rotated. Scaling, CRS conversion
and automatic scan registration are separate operations.

Positions are saved locally by source contents and coordinate frame. Reloading
an unambiguous source restores its committed position; previews are never
saved. Matching reads every source byte using bounded SHA-256 chunks; renaming a file keeps its identity, while changed contents require a new placement. For streamed scans, matching runs after loading completes so it does not delay the first points. Automatic restore and local saving become available once that background pass finishes; moves made meanwhile are preserved and then saved. Saving replaces only the positions changed in this session; when the saved positions cannot be read, nothing is overwritten and the viewer says that the change was not saved. The point of a rotation that an earlier version saved is only certain once its model has loaded, so until then that model cannot be moved, turned or locked. For a model with repeated shapes such a rotation can also be read wrongly, by the order the files are opened in: the viewer says so, and saves changes to that model's position only once it is turned again, reset or its placement is imported. Removing the scan stops the pass. **Export placements** downloads a versioned JSON manifest. A rotation is saved with the offset its pivot was measured from (`pivotOffset`), so the pivot is found again whichever frame the model is drawn in when it is opened next; files without it are read as before. Import
checks units, axes, frame and source identity before applying the entire group.
Repeated copies of one source need explicit instance bindings. Import respects
current locks. Placement is local to this browser workspace and is not shared
with collaboration peers.

Rendering, selection, snapping, bounds, section geometry and graphical exports
use the placed geometry. Existing measurements keep their recorded workspace
points and are labelled **Stale** after movement; remeasure them. Clash and scan
deviation results are invalidated and must be recomputed after applying a move.
Cancelling a preview restores prior measurement validity and analysis results;
a deviation result whose GPU buffers were overwritten during the preview must
be recomputed. Source-model comparison still describes authored changes rather
than registration offsets. STEP IFC exports retain authored coordinates;
graphical GLB and IFC5 geometry
exports include workspace placement. Export the placement manifest alongside
source IFC or scan files when sharing this arrangement. Transformed LAS/E57
writing is not provided; **Download positioned file…** writes a placed scan as
PLY instead (see [Download positioned scans](appearance.md#download-positioned-scans)).

After a completed deviation run, the Deviation panel reads every computed
point's signed distance back once and shows summary statistics: points
measured, signed mean, mean and RMS of |d|, standard deviation, P50, P95, P99
and maximum of |d|, and the share of points within an editable tolerance
(10 mm by default). A histogram above the colour legend counts points over
the same range as the ramp, with each bar in its ramp colour; points outside
the range are counted below it. Points the compute pass clamped at its 1 m
limit are counted separately, because their true distance is larger.
Percentiles are exact nearest-rank values of |d|, not estimates, found by a
radix select over the readback without copying it. Every figure takes at most
two linear passes, run in short slices so the viewer stays responsive at the
25-million-point cap. The readback holds 4 bytes per point in memory until
the next run or until the result is invalidated. A streamed COPC scan keeps
only the octree nodes the view needs, so its statistics and CSV describe the
points resident now: when the view adds or drops nodes, including when the
scan leaves the view entirely, deviation re-runs and the statistics are read
back again.

![Deviation statistics for a synthetic scan sampled from a real Archicad IFC with 4 mm noise and 25 mm offsets on some faces](../assets/deviation-statistics-panel.png)

The panel's **Export CSV** action writes the same statistics for each scan
asset, in metres, with the tolerance used. With several scan assets, a final
row pools all of their points. Each scan row names the scan's own model, its
GlobalId, Name and IFC class, resolved from the asset's federated id, so the
attribution holds in any load order and after other models are removed; the
Model column appears when several models are loaded. The renderer's
`readDeviationDistances()` method returns the signed distances grouped by scan
asset, and `readDeviationAssetStats()` returns per-asset statistics; both read
GPU deviation buffers only when called and report nothing for a scan asset
added after the run. Each asset carries the `expressId` and `modelIndex` it was
uploaded or bound with: the viewer binds a streamed scan to both through
`relabelPointCloudAsset(handle, expressId, modelIndex)` once its model is
registered. Recompute before exporting after a model change.

```ts
import { computeDeviationStatisticsAsync, type Renderer } from '@ifc-lite/renderer';

declare const renderer: Renderer;
const { values } = await renderer.readDeviationDistances();
// Sliced so the page keeps painting; `computeDeviationStatistics` is the
// synchronous form for a worker, the CLI or a test.
const stats = await computeDeviationStatisticsAsync(values, { tolerance: 0.01, clipRange: 1 });
console.log(stats.p95Abs, stats.withinTolerance?.share, stats.clippedCount);
```

### Scan to BIM: detect and review elements

The Point Clouds panel's **Scan to BIM** section runs **Detect elements** on a
loaded scan. It reads the scan's retained sample (up to 2 million points, or
the coarse COPC levels). When the section box is on and shown, it reads only
the points inside the box, mapped back through the scan's alignment. Planes and
cylinders are found off the main thread and turned into proposed `IfcWall`,
`IfcSlab`, `IfcColumn` and pipe elements in the coordinates of the active IFC
model, or the first one loaded. The proposals include that model's offsets,
its placement and the scan's alignment. Pipes are `IfcPipeSegment`, or
`IfcFlowSegment` in an IFC2X3 model. With no IFC model loaded, proposals use
the workspace coordinates. **Cancel** stops a running detection, and a second
**Detect** replaces it. The rules behind the proposals (wall pairing, default
thicknesses, floor and ceiling sides, snapping, confidence) are in the
[proposal contract](../api/wasm.md#scan-element-proposals).

The detected planes and cylinders are drawn over the scan, coloured by
proposed class: walls blue, slabs grey, columns orange, pipes green. The
review list shows each proposal's size, how it was derived, its confidence
and its fit (RMS and points). **Accept** or **Reject** each one, or use
**Accept all shown** and **Reject all shown** after filtering by class and
minimum confidence. Rejected proposals disappear from the overlay, and
accepted ones are drawn more opaque. A run ends when its scan or its IFC
model is removed; removing either while detection runs stops the worker and
discards its result.

**Create accepted elements** writes the accepted proposals into the IFC
model as one undo step, through the same path as the Model workspace's own
commands. The new elements appear in the model tree and the properties
panel, and they export with the model. Each element goes on the highest
storey whose floor is at or below its base, within 0.3 m; an element below
every floor goes on the lowest storey. Its geometry passes through that
storey's own frame:
- walls have a centred axis;
- slabs are the outline extruded by their thickness;
- columns have a circular profile;
- pipes are a circular member along the axis, reclassified as
  `IfcPipeSegment` or `IfcFlowSegment`.

Each element carries an `IfcLite_ScanDetection` property set with
`SourceScan`, `DetectionId`, `Basis`, `SourceDetections`, `Confidence`,
`FitRmsMetres` and `InlierPoints`. The set does not use the `Pset_` prefix,
which is reserved for buildingSMART's own property sets.

- **Create** acts on the accepted proposals the filter shows. Accepted
  proposals the filter hides are counted under the button, not created.
- Created proposals are marked **Created** while the target model holds an
  element with their GlobalId, so a reopened export still shows them.
  Undoing the batch makes them available to create again.
- **Detect again** starts a fresh review. If the target model already holds
  elements created from the same scan earlier in the session, the bar warns
  that creating again may duplicate them. It does not match new proposals to
  old elements, and it does not know about elements created in an earlier
  session.
- **Create** refuses when the scan's placement or alignment, or the workspace
  anchor, has changed since detection: detect again first.

Editing must be on. With no IFC model loaded, **Create a blank IFC model**
adds one beside the scan to hold the elements.

World Context refreshes its Cesium model after movement pauses, using the same
placed geometry. Its previous model stays visible until the replacement is ready;
the WebGPU view updates immediately throughout the move.

Both the 3D cut and the 2D drawing resolve section percentages from the same
placed bounds, including a model moved beyond its original extent.
Construction projection also uses the placed floor elevations. Moving a model
and its section plane together preserves the floor/ceiling projection bands and
the resulting drawing geometry, for either section direction. Floor bands
refresh when the model moves or its storey membership changes; no reload is
needed. See [2D drawings after repositioning](drawing-2d.md#drawings-after-repositioning).

![A real Archicad IFC section after moving the model up 100 metres](../assets/model-reposition-section.png)

Large translations and their subsequent fine corrections are retained in double
precision. Mesh and scan vertices stay near their own decode/draw origins;
manual correction is composed before GPU narrowing. Precision still depends on
the source data, a scan's spatial extent and the final distance from the render
origin. Bring distant data near the reference before millimetre adjustment;
repositioning cannot recover detail already rounded in the source file.

## Merging to a Single File (CLI)

In-viewer federation keeps each model as a separate file with an ID offset. When
you instead want to bake several models into one physical IFC file, use the
`ifc-lite merge` command:

```bash
ifc-lite merge a.ifc b.ifc --out fed.ifc
```

Pass two or more input files (positional args) and one `--out` target. The
spatial hierarchy (sites, buildings, storeys) is unified by name and elevation by
default so the merged file has one coherent tree rather than duplicated
containers.

| Flag | Values | Default | Effect |
|------|--------|---------|--------|
| `--out <file>` | path | required | Output file path |
| `--schema` | `IFC2X3` / `IFC4` / `IFC4X3` | `IFC4` | Output schema version |
| `--unit-reconciliation` | `auto` / `normalize` / `assume-shared` | `auto` | How to handle models whose length unit differs from the first file, or that hold values in another plane angle, area or volume unit. `auto` federates them as separate projects; `normalize` rescales models with another length unit into the first file's units and converts no angles; `assume-shared` forces one project without rescaling. Other units, such as mass or currency, are never converted; a warning names those that differ |
| `--merge-sites` | `single` / `by-name` | combined heuristic | How `IfcSite` records are matched across models |
| `--merge-buildings` | `single` / `by-name` | combined heuristic | How `IfcBuilding` records are matched |
| `--merge-storeys` | `by-name` / `by-elevation` / `by-name-then-elevation` | combined heuristic | How `IfcBuildingStorey` records are matched |
| `--drop-empty-containers` | flag | off | Leave out sites, buildings, storeys and spaces the merged model leaves holding nothing (the "Merge Projects" recipe step matching alone does not cover) |
| `--json` | flag | off | Emit machine-readable stats (entity counts, warnings) to stdout |

## FederatedModel Type

Each loaded model is tracked as a `FederatedModel` in the viewer store. This
excerpt shows the federation fields; the full type in
`apps/viewer/src/store/types.ts` also carries the data store, geometry, load
state and placement fields:

```typescript
interface FederatedModel {
  id: string;            // UUID generated on load
  name: string;          // Display name (file name by default)
  idOffset: number;      // Global ID offset
  maxExpressId: number;  // Highest local expressId this model owns
  visible: boolean;      // Visibility state
  collapsed: boolean;    // Hierarchy tree state
  hasOverlayCapacity?: boolean; // false when the overlay ID range is exhausted
  loadState?: 'pending' | 'streaming-geometry' | 'hydrating-metadata' | 'complete' | 'error';
}
```

## Performance Considerations

- Memory use grows with the total entity and geometry count across all models
- The FederationRegistry resolves IDs in O(1) local->global, O(log N) global->local
- Hiding or showing a model rebuilds the merged mesh list from the visible models
- Several very large models can exceed what one browser tab handles well; see
  the [Performance Guide](performance.md) and the [server](server.md) option

## IFC5 Federated Layers

For IFC5 (IFCX) files, federation works differently - files can be loaded as **overlay layers** where later files override properties from earlier ones:

```typescript
import { parseFederatedIfcx } from '@ifc-lite/ifcx';

const result = await parseFederatedIfcx([
  { buffer: baseBuffer, name: 'base-model.ifcx' },
  { buffer: overlayBuffer, name: 'add-fire-rating.ifcx' },
]);

// Properties from the overlay take precedence
// Wall now has FireRating property from the overlay file
```

`addIfcxOverlay` adds a further layer to an existing result. In the viewer,
open a stack by dropping several `.ifcx` files together or by choosing
**Open .ifcx files** in the empty **Layer stack** panel. When an IFCX stack is
the only open model, **Add model** appends overlays to it. This loads the model
again, so the viewer asks first if it has unexported changes. While another model
is still loading, the file becomes a model of its own instead. The panel lists the
strongest layer first. A loaded non-IFCX model cannot accept IFCX overlays.

A layer removes a child by setting its edge to `null`. The child leaves the model
with everything only it holds. To move a child, also add an edge to it from its
new parent, in the same layer or any other. A child that takes its former parent
below it becomes the new root. Pointing an edge at another node does not remove
the old child: it stays in the model, as a root if nothing else holds it, even
when another parent removes it with `null`.

See the [IFC5 Parsing Guide](parsing.md) for more details on IFCX format support.


## Filename tags in saved workflows

[Session automation](flow.md#file-slots-reports-and-portability) loads models
through the same federation loader and can assign model tags from their original
filenames. All matching rules union their tag names, preserving manual tags.
Checks target qualified file slots, exact filenames or normalized tag names.
Duplicate filenames require explicit slot bindings; comparison A/base and B/head
roles must each resolve exactly one model.
