# Developer workflows

Start with the result you need. The TypeScript SDK and CLI support headless work; geometry and rendering are separate choices.

| Task | Entry point | Runtime |
|------|-------------|---------|
| Query and edit a loaded IFC model | `@ifc-lite/sdk/headless` → `openModel` | Node or browser |
| Parse into a source data store | `@ifc-lite/parser` → `parseModel` | Node or browser |
| Inspect files and automate checks | `@ifc-lite/cli` → `ifc-lite` | Node |
| Extract meshes for your engine | `@ifc-lite/geometry` → `GeometryProcessor` | WASM-capable Node or browser |
| Process through a native service | `@ifc-lite/server-client` + Rust server | HTTP client + server |
| Integrate from Rust | `ifc-lite-core`, `ifc-lite-processing` | Native Rust |
| Extract geometry in Python | `ifclite-geom` | Python; see the wheel's supported platforms |

The [TypeScript reference](../api/typescript.md) lists the modular packages. [Rust](../api/rust.md) and [Python](../api/python.md) have their own contracts; they do not imply every scripting namespace is available in every runtime.

## First useful result

Use a [supported Node.js version](../contributing/setup.md#required-tools).
In a separate project directory, install the packages and a TypeScript runner.
Written for release 20.1.0 (`@ifc-lite/sdk` 16.0.0, `@ifc-lite/parser` 11.10.0,
`@ifc-lite/data` 7.6.1).

```bash
npm install @ifc-lite/sdk @ifc-lite/parser @ifc-lite/data
npm install --save-dev tsx typescript @types/node
```

To only list walls with their own and type `FireRating`, use the short script
in the [README](https://github.com/LTplus-AG/ifc-lite#parse-an-ifc-file). The two standalone scripts
below cover editing a copy and adding up slab volumes separately so a problem
in one job never blocks the other.

Under normal settings, `openModel` and the parser write nothing to standard
output (warnings go to `console.warn` / stderr). If `IFC_DEBUG=true` is set in
the environment, debug logs write through `console.log` and `console.debug`
(stdout in Node), so scripts that pipe JSON redirect them to `console.error`
before importing.

## Edit a copy and verify it

Save this as `rate-walls.mts` and run `npx tsx rate-walls.mts model.ifc rated.ifc`.
Use this rule only if your project calls for `EI60` on unrated exterior walls.

```typescript
import { readFile, writeFile } from 'node:fs/promises';

console.log = console.info = console.debug = console.error;
const { openModel } = await import('@ifc-lite/sdk/headless');
type Model = Awaited<ReturnType<typeof openModel>>;
type Ref = Parameters<Model['bim']['properties']>[0];
type Reading = { source: 'element' | 'type' | 'missing' | 'review'; value: string | boolean | null };

const commonSets = ({ bim }: Model, ref: Ref) => [bim.properties(ref), bim.typeProperties(ref)?.properties ?? []].map(s => s.filter(p => p.name === 'Pset_WallCommon'));
function wallProp(m: Model, ref: Ref, key: 'IsExternal' | 'FireRating'): Reading {
  const [own, typ] = commonSets(m, ref).map(s => s.flatMap(p => p.properties.filter(x => x.name === key)));
  const rows = own.length ? own : typ, val = rows[0]?.value;
  if (!rows.length) return { source: 'missing', value: null };
  if (rows.length === 1 && ((key === 'IsExternal' && typeof val === 'boolean') || (key === 'FireRating' && typeof val === 'string' && val.trim() !== ''))) {
    return { source: own.length ? 'element' : 'type', value: val };
  }
  return { source: 'review', value: null };
}

const [, , input, output] = process.argv;
if (!input || !output) throw new Error('Usage: npx tsx rate-walls.mts <input.ifc> <new-output.ifc>');
const model = await openModel(await readFile(input));
try {
  if (model.report.completeness !== 'complete') throw new Error('Incomplete or unknown scan');
  const walls = model.bim.query().byType('IfcWall').toArray().map(({ ref, globalId }) => {
    const ext = wallProp(model, ref, 'IsExternal'), fire = wallProp(model, ref, 'FireRating');
    const skip = ext.source === 'review' || fire.source === 'review';
    return { ref, id: globalId, ext, fire, skip, needsEdit: !skip && ext.value === true && fire.source === 'missing', raw: skip ? JSON.stringify(commonSets(model, ref)) : '' };
  });
  if (walls.some(w => !w.id.trim()) || new Set(walls.map(w => w.id)).size !== walls.length) throw new Error('Blank or duplicate wall GlobalId');
  for (const w of walls) if (w.needsEdit) model.bim.mutate.setProperty(w.ref, 'Pset_WallCommon', 'FireRating', 'EI60');
  const out = model.bim.export.ifc(null, { onWarnings: lines => { throw new Error(lines.join('\n')); } });
  const bytes = typeof out === 'string' ? new TextEncoder().encode(out) : out;
  const check = await openModel(bytes);
  try {
    if (check.report.completeness !== 'complete') throw new Error('Incomplete export scan');
    const saved = check.bim.query().byType('IfcWall').toArray();
    if (saved.length !== walls.length) throw new Error('Wall count changed');
    const byId = new Map(saved.map(w => [w.globalId, w.ref]));
    for (const w of walls) {
      const ref = byId.get(w.id);
      if (!ref) throw new Error('Missing wall ' + w.id);
      if (w.skip) { if (JSON.stringify(commonSets(check, ref)) !== w.raw) throw new Error('Skipped wall changed: ' + w.id); continue; }
      const fire = wallProp(check, ref, 'FireRating'), ext = wallProp(check, ref, 'IsExternal');
      const want = w.needsEdit ? { source: 'element', value: 'EI60' } : w.fire;
      if (fire.source !== want.source || fire.value !== want.value || ext.source !== w.ext.source || ext.value !== w.ext.value) throw new Error('Check failed for ' + w.id);
    }
  } finally { check.close(); }
  await writeFile(output, bytes, { flag: 'wx' });
  process.stdout.write(JSON.stringify({ totalWalls: walls.length, changed: walls.filter(w => w.needsEdit).map(w => w.id), skipped: walls.filter(w => w.skip).map(w => w.id) }) + '\n');
} finally { model.close(); }
```

- **What it checks:** complete record scans before and after export, unique non-blank wall `GlobalId`s, `IsExternal` and `FireRating` across all `Pset_WallCommon` occurrence sets before type sets, export warnings, unchanged wall count, both value and source (`element`, `type`, or `missing`) for every edited/clean wall, unchanged raw `Pset_WallCommon` entries for skipped walls, and exclusive creation (`{ flag: 'wx' }`).
- **What it does not check:** other properties, geometry, or IFC schema rules.
- **When walls are skipped or refused:** inspect `skipped` (walls with blank or duplicate `IsExternal`/`FireRating` that were left untouched); fix blank/duplicate `GlobalId`s in the source or pick a new output path. Use `bim.property` only when you want occurrence-only values.

## Add up slab volumes

Save this as `slab-volumes.mts` and run `npx tsx slab-volumes.mts model.ifc`.

```typescript
import { readFile } from 'node:fs/promises';

console.log = console.info = console.debug = console.error;
const { openModel } = await import('@ifc-lite/sdk/headless');
const { extractProjectUnits, extractQuantitiesOnDemand, extractTypeQuantitiesOnDemand, quantitySiScale } = await import('@ifc-lite/parser');
const { QuantityType, RelationshipType } = await import('@ifc-lite/data');
const AGREED = new Set(['Qto_SlabBaseQuantities', 'BaseQuantities']);
const pickNet = (sets: ReturnType<typeof extractQuantitiesOnDemand>) => ({
  agreed: sets.filter(s => AGREED.has(s.name)).flatMap(s => s.quantities.filter(q => q.name === 'NetVolume')),
  otherSets: [...new Set(sets.filter(s => !AGREED.has(s.name) && s.quantities.some(q => q.name === 'NetVolume')).map(s => s.name))],
});

const model = await openModel(await readFile(process.argv[2] ?? 'model.ifc'));
try {
  if (model.report.completeness !== 'complete') throw new Error('Incomplete or unknown scan');
  const { bim, store } = model;
  const slabs = bim.query().byType('IfcSlab').toArray();
  const ids = new Set(slabs.map(s => s.ref.expressId));
  const checkByHand: string[] = [], assemblies: number[] = [], inherited: number[] = [];
  let topSlabs = 0, counted = 0, sum = 0;

  if (slabs.length) {
    const projects = store.entityIndex.byType.get('IFCPROJECT') ?? [];
    if (projects.length !== 1) throw new Error('Need one IfcProject for unit lookup');
    const units = extractProjectUnits(store.source, store.entityIndex, projects[0]);

    for (const { ref: { expressId: id } } of slabs) {
      const seen = new Set<number>();
      let cur = id, covered = false;
      while (true) {
        if (seen.has(cur)) throw new Error('Aggregation cycle at #' + cur);
        seen.add(cur);
        const parents = store.relationships.getRelated(cur, RelationshipType.Aggregates, 'inverse');
        if (parents.length > 1) throw new Error('Multiple parents for #' + cur);
        if (parents[0] === undefined) break;
        if (ids.has(parents[0])) covered = true;
        cur = parents[0];
      }
      if (covered) continue;
      topSlabs++;

      const hasParts = store.relationships.getRelated(id, RelationshipType.Aggregates, 'forward').length > 0;
      const own = pickNet(extractQuantitiesOnDemand(store, id));
      const useType = !own.agreed.length && !own.otherSets.length && !hasParts;
      const picked = useType ? pickNet(extractTypeQuantitiesOnDemand(store, id)?.quantities ?? []) : own;
      const q = picked.agreed[0], scale = q ? quantitySiScale(q, units) : Number.NaN;
      const other = own.otherSets.length ? own.otherSets : picked.otherSets;
      let reason = '';
      if (!q) reason = other.length ? 'NetVolume only in ' + other.join(', ') : hasParts ? 'assembly without own NetVolume' : 'missing NetVolume';
      else if (picked.agreed.length !== 1 || q.type !== QuantityType.Volume) reason = 'ambiguous NetVolume';
      else if (!Number.isFinite(scale) || scale <= 0) reason = 'unreadable unit';
      else if (q.explicitUnitSiScale === undefined && units.isOmitted('VOLUMEUNIT') && units.isOmitted('LENGTHUNIT')) reason = 'missing unit';
      else if (q.value === 0) reason = 'verify zero against source';
      else if (q.value < 0 || !Number.isFinite(q.value * scale)) reason = 'invalid NetVolume';

      if (reason || !q) { checkByHand.push('#' + id + ' ' + reason); continue; }
      const next = sum + q.value * scale;
      if (!Number.isFinite(next)) throw new Error('Volume sum overflowed');
      sum = next; counted++;
      if (hasParts) assemblies.push(id); if (useType) inherited.push(id);
    }
  }
  process.stdout.write(JSON.stringify({ topSlabs, counted, sumOfValuesFoundM3: counted ? sum : null, assemblies, inherited, checkByHand }) + '\n');
} finally { model.close(); }
```

### What the total covers

- **What it checks:** counts only `NetVolume` from `Qto_SlabBaseQuantities` or IFC2X3's `BaseQuantities` (add another verified whole-slab set to `AGREED` only after checking its measurement rules), converts units with `quantitySiScale`, guards overflow, skips child slabs under a parent slab (including through intermediate non-slab parts; `RelationshipType.Aggregates` also includes `IfcRelNests`), and puts every uncounted top slab into `checkByHand` with its reason and any non-standard set names found. When `VOLUMEUNIT` is omitted from the file, `quantitySiScale` falls back to the cube of `LENGTHUNIT`; if both are omitted, the slab goes to `checkByHand` as `missing unit`. When `counted` is `0`, `sumOfValuesFoundM3` is `null`.
- **What it does not check:** out-of-range simple quantities are logged to `stderr` by `[quantity-collect]` and dropped without a flag on the returned array, so check `stderr` warnings before accepting the sum. The flat reader can also return `0` for an absent measurement (flagged in `checkByHand`). Independently modelled overlapping slabs are not detected.
- **What to do next:** resolve every entry in `checkByHand`, verify `assemblies` (to confirm each parent `NetVolume` covers non-slab children) and `inherited` slabs, and inspect `stderr` before using the sum.

### Optional: split by material

Call `addMaterialShares(store, id, q.value * scale, byMaterial, excluded, estimated)` for each counted slab above, and report `excluded` separately so an unresolved split never drops a valid net volume. Report `estimated` too: the file gives these slabs only thicknesses, so their split assumes that every layer covers the whole slab. A layer with a recess has a different real volume. `extractMaterialVolumes` splits a plain list of materials into equal parts, because the file doesn't say how much of each there is; the function below excludes such slabs. Note that a matching numeric volume alone cannot prove which quantity set `extractMaterialVolumes` read:

```typescript
import { extractMaterialVolumes, type IfcDataStore } from '@ifc-lite/parser';

function addMaterialShares(
  store: IfcDataStore, id: number, slabVolumeM3: number,
  byMaterial: Map<number, number>, excluded: number[], estimated: number[],
): void {
  const v = extractMaterialVolumes(store, id), shares = v.associations[0]?.shares;
  if (!v.complete || v.volumeSource !== 'NetVolume' || v.elementVolume !== slabVolumeM3 ||
      v.associations.length !== 1 || !shares?.length || shares.some(s => s.materialId === null || s.volume === null) ||
      (shares.length > 1 && shares.some(s => s.fractionSource === 'equal'))) { // a guess: the file gives no proportions
    excluded.push(id);
    return;
  }
  if (shares.length > 1 && shares.some(s => s.fractionSource === 'thickness' || s.fractionSource === 'width-quantity')) estimated.push(id);
  for (const { materialId, volume } of shares) {
    if (materialId !== null && volume !== null) byMaterial.set(materialId, (byMaterial.get(materialId) ?? 0) + volume);
  }
}
```

### Reproducible edits

For the edit example below, save a model with at least one `IfcBuildingStorey`
as `model.ifc` in your working directory. The example takes the first storey
as the new wall's parent.

Edits made through `model.bim.store` get fresh random GlobalIds. To make an edit session reproducible, pass a seeded `[0, 1)` source as `backend.guidRandom`: every GlobalId the session authors, including the property sets `bim.export.ifc()` writes, then comes from it, so the same model, edits and seed export the same `DATA` section. The header carries a timestamp, so compare from `DATA;` on. Every call that writes GlobalIds draws from the one source, an `export.ifc()` included, so the guarantee holds for the same sequence of calls: an extra export or check in between moves the GlobalIds that follow it.

```typescript
import { readFile } from 'node:fs/promises';
import { openModel } from '@ifc-lite/sdk/headless';

let state = 42;
const guidRandom = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296);
const model = await openModel(await readFile('model.ifc'), { backend: { guidRandom } });
try {
  const modelId = model.bim.model.activeId();
  if (!modelId) throw new Error('No active model');
  const storey = model.bim.store.listStoreyLevels(modelId)[0];
  if (!storey) throw new Error('No IfcBuildingStorey found');
  model.bim.store.addWall(modelId, storey.expressId, { Start: [0, 0, 0], End: [5, 0, 0], Thickness: 0.2, Height: 3 });
  console.log(model.bim.export.ifc());
} finally {
  model.close();
}
```

For a terminal workflow:

```bash
npx @ifc-lite/cli info model.ifc --json
npx @ifc-lite/cli query model.ifc --type IfcDoor --props --json
```

## Reference model and runnable recipes

The independently authored ArchiCAD FZK reference model has five doors.
From the repository root, fetch the model, verify its hash and run the
extraction recipe. If you also want geometry without Rust, run
`pnpm build:wasm:fetch` after installation and before the filtered build.

```bash
pnpm install
pnpm fixtures ara3d/AC20-FZK-Haus.ifc
pnpm fixtures:check ara3d/AC20-FZK-Haus.ifc
pnpm exec turbo build --filter=ifc-lite-headless-workflows --concurrency=2
node examples/headless-workflows/dist/extract.mjs tests/models/ara3d/AC20-FZK-Haus.ifc
```

Expect a JSON object with `schema` set to `IFC4` and five entries in
`doors`. If verification fails, repeat the fixture fetch. If Node cannot
find `dist/extract.mjs`, confirm you ran the filtered build from the root.
Data extraction does not initialize geometry.

The [complete recipe files](https://github.com/LTplus-AG/ifc-lite/tree/main/examples/headless-workflows) share one helper that opens the model, requires known complete record coverage, and closes it on success or error.

| Recipe | Run from the repository root | Result |
|--------|------------------------------|--------|
| Extract data | `node examples/headless-workflows/dist/extract.mjs tests/models/ara3d/AC20-FZK-Haus.ifc` | JSON containing five doors with exact IFC attribute names |
| Validate IDS | `node examples/headless-workflows/dist/validate.mjs tests/models/ara3d/AC20-FZK-Haus.ifc examples/headless-workflows/doors-have-names.ids` | Native report evaluating five door names |
| Edit/export/reopen | `node examples/headless-workflows/dist/edit.mjs tests/models/ara3d/AC20-FZK-Haus.ifc /tmp/edited.ifc` | A checked property is verified after reopening the exported file |
| Extract geometry | `node examples/headless-workflows/dist/geometry.mjs tests/models/ara3d/AC20-FZK-Haus.ifc /tmp/model.glb` | A GLB assembled from the processor's meshes |
| Run a service | `node examples/headless-workflows/dist/server.mjs` | `POST /doors`, bounded workers and request cancellation |

Use a new, writable output path for each export. The edit recipe writes
the IFC file, reopens it and checks the same door by `GlobalId`. Look for
`"Checked":true` in its JSON output. A different input needs a door with
a `GlobalId` for this step.

The same folder also holds an experimental InfluxDB 2 telemetry mapping recipe (`dist/influx.mjs`, with a `--demo` mode that needs no database); see its [README](https://github.com/LTplus-AG/ifc-lite/tree/main/examples/headless-workflows#influxdb-2--ifc-mapping-spike-8090).

The IDS recipe exits 1 for a failed specification and 2 when no entities were evaluated. It retains the native report rather than turning an empty evaluation into a success summary. Use your own IDS document to test different requirements.

Published consumers get the WASM package through npm. The processor recipe uses the canonical export path and always disposes the processor. To feed meshes directly into another engine, preserve per-mesh origins and the returned coordinate frame; follow the [geometry guide](geometry.md) and the [Three.js integration](../tutorials/threejs-integration.md).

The geometry recipe first parses data to require complete record coverage, closes that session, then initializes the geometry processor. This adds a data-parse pass before mesh processing. Its JSON result includes the scan report; complete record coverage does not imply complete geometry coverage.

## A cancellable local service

The service recipe accepts IFC bytes at `POST /doors` and runs each query in an owned Node worker. Disconnect and timeout terminate that worker, including synchronous parsing work. It limits uploads to 16 MiB, concurrent requests to two, and each operation to 30 seconds. These are explicit example budgets; the [Rust server](server.md) provides the native processing deployment path.

Start the service in one terminal and leave it running.

```bash
node examples/headless-workflows/dist/server.mjs
```

In a second terminal at the repository root, use the address printed by the
server. The default is shown below. If the port is busy, set `PORT` to a free
port before starting the service.

```bash
curl -i -sS -H 'Content-Type: application/octet-stream' --data-binary @tests/models/ara3d/AC20-FZK-Haus.ifc http://127.0.0.1:3001/doors
curl -i -sS http://127.0.0.1:3001/health
```

Expect `"ok":true` and five doors. After the request finishes, an idle server
returns `{"activeRequests":0,"activeWorkers":0}` from `/health`. A 400 response
includes a code and message for a refused query. For 413, use a smaller file.
For 503, wait for an active request to finish. Stop the server with Ctrl+C.

The worker input is an exact transferred allocation, so a pooled Node Buffer cannot expose unrelated bytes. Results and parse refusals are JSON; interrupted requests release their worker before the concurrency slot is reused.

## What a check covers

`readFile`, `File.arrayBuffer()` and `Response.arrayBuffer()` read the whole
input. `openModel` calls `parseModel`, which unpacks IFCZIP and copies the STEP
bytes for parsing. Geometry batches do not make that input read incremental.
Allow space for source bytes, tables, worker copies and meshes. Reopening
an export while the original is open also keeps both models in memory.

1. For HTTP, check `response.ok`. Compare byte length or a digest with a
   trusted source when delivery matters. Even a valid STEP footer cannot
   prove that the sender exported everything you expected.
2. Require a valid envelope and `report.completeness === 'complete'`.
   Check expected classes and counts separately. A valid empty DATA section
   can pass. A geometry stream's `complete` only marks its end.
3. For IDS, report `targetScope` if present. Compare `specificationResults`
   with the intended rules. Show each `status`, `applicableCount`,
   `passedCount`, `failedCount` and `error`. A rule that could not run can
   have status `fail` with zero failed entities. `not_applicable` means
   no pass was established. Check cardinality too. For set rules, report
   `setResultsTruncated`. An empty failure list cannot certify unchecked
   entities, omitted rules or a whole model when only a subset ran.

## Integration contracts to keep explicit

A scan report describes record coverage, independently of IDS/schema conformance and geometry coverage. Treat `unknown` as unknown. The validated loader refuses invalid envelopes; the tolerant `IfcParser.parseColumnar` remains available for recovery tooling. See [parsing](parsing.md#load-step-data-without-a-viewer).

Use `bim` for queries that include pending edits; `model.store` is the original source snapshot. A reference pairs a session `modelId` with its local `expressId`. IFC `GlobalId` is a different identifier, and the same EXPRESS number in two loaded files identifies different records. Use an explicitly verified source identity when persisting results across sessions. See [stable identity](stable-identity.md).

`model.capability(operation)` tells you whether a backend method is implemented/configured. It does not guarantee a native runtime or valid input. The session throws structured errors for unsupported operations and backend calls after close. Closing releases preparation caches; source arrays remain alive while your application retains them. See [the SDK lifecycle](scripting-sdk.md#open-a-headless-model).

File length units, normalized mesh metres, Y-up mesh coordinates and IFC Z-up coordinates are separate contracts. Preserve `coordinateInfo` and mesh origins when handing geometry to another system. See [coordinate handling](../architecture/coordinate-handling.md).

For a failure report, include package/runtime versions, the operation, structured error/scan codes, and a shareable reproducing fixture or its hash. Keep credentials and private model bytes out of reports. See [error handling](error-handling.md).
