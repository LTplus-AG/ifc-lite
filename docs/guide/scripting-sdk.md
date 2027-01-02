# Scripting SDK

The `@ifc-lite/sdk` package is the scriptable BIM API behind `ifc-lite eval`, `ifc-lite run`, the viewer's script console, and the extension system. Everything hangs off a single `bim` object: query entities, read properties and quantities, walk the spatial tree, edit properties, run clashes, and export, all through one typed surface.

## Quick Start

In Node or browser scripts, open a file with `openModel` from `@ifc-lite/sdk/headless`, check `report.completeness`, target the active model with `bim.model.activeId()` (never hardcode `'default'`), query with `bim.query()`, and save with `bim.export.ifc()`:

```typescript
import { readFile, writeFile } from 'node:fs/promises';
import { openModel } from '@ifc-lite/sdk/headless';

const model = await openModel(await readFile('model.ifc'));
try {
  if (model.report.completeness !== 'complete') {
    throw new Error('Incomplete or unknown record scan');
  }
  const activeModelId = model.bim.model.activeId();
  if (!activeModelId) throw new Error('No active model');

  const wall = model.bim.query().byType('IfcWall').toArray()
    .find((e) => e.ref.modelId === activeModelId);
  if (!wall) throw new Error('The active model has no IfcWall');

  model.bim.mutate.setProperty(wall.ref, 'Pset_WallCommon', 'FireRating', 'REI 120');
  await writeFile('edited.ifc', model.bim.export.ifc(), { flag: 'wx' });
} finally {
  model.close();
}
```

For full edit-and-verify scripts, see [Edit a copy and verify it](developer-workflows.md#edit-a-copy-and-verify-it). For mutation rules and undo/export behavior, see [Mutations](mutations.md). For running scripts from the terminal, see [CLI Toolkit](cli.md).

## SDK vs. QuickJS Sandbox

Scripts run in two environments with different `bim` shapes. Pick the calls that match where your code runs:

| Task | Direct SDK (`openModel`, CLI `eval`/`run`, host `BimContext`) | QuickJS Sandbox (viewer script editor, extensions, `@ifc-lite/sandbox`) |
|------|---------------------------------------------------------------|------------------------------------------------------------------------|
| Query elements | Fluent builder: `bim.query().byType('IfcWall').toArray()` | Direct lookup: `bim.query.byType('IfcWall')` (returns array directly) |
| Read properties and quantities | Top-level helpers: `bim.properties(ref)`, `bim.quantities(ref)` | Under `bim.query`: `bim.query.properties(entity)`, `bim.query.quantities(entity)` |
| Validate IDS against active model | `await bim.ids.validateModel(idsXml)` | `await bim.ids.validate(idsXml)` |
| Explicit IFC property type | 5th arg: `bim.mutate.setProperty(ref, pset, prop, val, dataType)` | 4 args only: `bim.mutate.setProperty(entity, pset, prop, val)` |
| Export warnings (`ifc`, `csv`) | Pass `onWarnings` for both formats. Headless IFC logs warnings to the console by default. CSV drops warnings without a callback. | Logged automatically at `warn` level and passed to host `onExportWarnings` |
| Active model ID | `bim.model.activeId()` (check for `null`; never hardcode `'default'`) | `bim.model.activeId()` (check for `null`; never hardcode `'default'`) |
| Host-specific namespaces | `bim.style` needs direct store access, available with `openModel`, CLI and MCP. The direct SDK also provides `bim.create.fromAgs4` and `bim.create.parseAgs4`. | `bim.ui`, `bim.network`, `bim.semantic` (host-granted only) |

## The `bim` API surface

The `bim` object (a `BimContext`) groups its capabilities into namespaces, plus a set of top-level helpers for the common query paths. The main namespaces:

| Namespace | Purpose |
|-----------|---------|
| `bim.model` | Loaded-model management (list, active model) |
| `bim.query()` | Start a fluent entity query chain |
| `bim.viewer` | Colorize, isolate, hide/show, section, fly-to (drives a running viewer) |
| `bim.mutate` | Property and attribute edits — see [Mutations](mutations.md) |
| `bim.store` | Document-level edits (add/remove entities, positional attributes) — see [Mutations](mutations.md) |
| `bim.lens` | Lens visualization presets |
| `bim.create` | Create IFC elements from scratch |
| `bim.export` | Export to CSV, JSON, IFC/STEP, HBJSON, DFJSON — see [Exporting](exporting.md) |
| `bim.clash` | Run clash rules and the discipline matrix |
| `bim.georef` | Read and write georeferencing (IfcProjectedCRS + IfcMapConversion; IFC2X3 ePSet convention), fail-closed — see [Georeferencing](#georeferencing) |
| `bim.cost` | Read and evaluate IFC 5D cost schedules, items, values, and quantities |
| `bim.structural` | Read-only access to IFC structural analysis data (analysis models, members, connections, activities, load/result groups) |
| `bim.ids` | IDS validation; `bim.ids.authoring` opens, edits (through grounded operations), lints and writes IDS documents |
| `bim.bcf` | BCF topics, comments, viewpoints |
| `bim.style` | Persistent colour: writes `IfcSurfaceStyle` / `IfcStyledItem` into the model so the exported file opens coloured. Headless contexts (`openModel`, CLI, MCP) only; a backend without store access, including the browser viewer's, throws |
| `bim.files`, `bim.schedule`, `bim.spatial`, `bim.spaces`, `bim.drawing`, `bim.list`, `bim.bsdd`, `bim.events`, `bim.sandbox` | Supporting namespaces (file access, scheduling, spatial ops, space program, 2D drawings, entity tables, bSDD lookups, events, sandboxed sub-scripts) |

With a viewer backend, `await bim.model.bounds(ref)` reads an element's
axis-aligned world bounds in IFC Z-up metres. The reference identifies the
owning model and local EXPRESS ID. The method returns `null` when no
bounds are available.

`bim.model.units(modelId?)` returns the project's `length`, `area`, and `volume`
units (`{ symbol, siScale }` or `{ unresolved: true }` when the file's
declaration cannot be read or multiple projects in one file disagree),
defaulting to the active model and returning `null` when no matching model is
loaded. A later project that declares no length unit has the units of the file's
first project. Per-quantity `IfcPhysicalSimpleQuantity.Unit` overrides, IFCX stated
units, and owning-project units in multi-project files travel on each entry
returned by `bim.query.quantities(entity)` / `bim.quantities(ref)` as
`explicitUnit`, `explicitUnitSiScale`, and `explicitUnitUnresolved`.
`bim.export.csv(entities, { columns, targetUnits, quantityColumns, filename })`
requires an options object with a `columns` array of strings. Use `columns: []`
for planned quantity columns alone. The sandbox throws an error if you omit
the options or supply invalid columns.
The method accepts optional host-side `targetUnits` (`length`, `area`, `volume`) and
`quantityColumns` (`nameIncludes`, `maxColumns`, `includeOpeningDimensions`) so
quantity columns (and door/window `OverallWidth`/`OverallHeight` fallbacks) are
planned and converted on the host over all exported entities, readable zeros
stay `0`, colliding unit symbols with different scales get disambiguated
headers (for example `GrossWeight (ton, 907.18474 kg)`), and unreadable,
mixed-unit, or `maxColumns`-truncated columns are reported without changing
existing `bim.export.csv()` callers. In the host SDK you can pass an
`onWarnings` callback to receive those warnings; inside the script sandbox,
callbacks cannot cross the sandbox boundary so CSV warnings are emitted
automatically to the script log (`warn`) and to the host's `onExportWarnings`
callback:

```ts
const units = bim.model.units();
if (!units || units.length.unresolved === true || units.area.unresolved === true || units.volume.unresolved === true) {
  console.warn('Cannot export converted CSV: one or more project units could not be read.');
} else {
  const walls = bim.query().byType('IfcWall').toArray().map((e) => e.ref);
  bim.export.csv(walls, {
    columns: ['Name', 'Type', 'GlobalId'],
    targetUnits: { length: units.length, area: units.area, volume: units.volume },
    quantityColumns: { includeOpeningDimensions: true },
    onWarnings: (warnings) => warnings.forEach((w) => console.warn(w)),
  });
}
```

On top of the namespaces, `BimContext` exposes direct helpers for the hot paths, so you rarely reach into internals: `bim.query()`, `bim.entity(ref)`, `bim.properties(ref)`, `bim.quantities(ref)`, `bim.materials(ref)`, `bim.classifications(ref)`, `bim.storeys()`, `bim.contains(ref)`, `bim.containedIn(ref)`, `bim.storey(ref)`, `bim.path(ref)`, and more.

```js
// Fluent query
const externalWalls = bim.query()
  .byType('IfcWall')
  .where('Pset_WallCommon', 'IsExternal', '=', true)
  .toArray();

// Direct helpers
const storeys = bim.storeys();
for (const s of storeys) {
  console.log(`${s.name}: ${bim.contains(s.ref).length} elements`);
}
```

### Authoring IDS from a script

In the local viewer SDK, `bim.ids.validateModel(idsXml)` checks IDS XML
against the active IFC model, including pending edits. The viewer's script
sandbox exposes this operation as `await bim.ids.validate(idsXml)`. Extension
commands need the `model.read` grant.

`bim.ids.authoring` edits IDS documents with the typed operations and
grounding gate that the IDS editor and the MCP `ids_apply_ops` tool use (see
[Writing IDS documents](ids.md#writing-ids-documents)). A batch that names an entity, property
set or property the IFC schema does not have is refused as a whole. The
result lists each problem with ranked candidates. Accepted batches can be
undone with `doc.undo()` and reapplied with `doc.redo()`. `bim.ids.authoring.create(title)`
starts an empty document.

```ts
import { readFile } from 'node:fs/promises';
import { openModel } from '@ifc-lite/sdk/headless';

const model = await openModel(await readFile('model.ifc'));
try {
  if (model.report.completeness !== 'complete') throw new Error('Incomplete record scan');
  const { bim } = model;
  const xml = await readFile('rules.ids', 'utf8');
  const doc = await bim.ids.authoring.open(xml);
  const spec = doc.doc.nodes.specs[0];
  if (!spec) throw new Error('IDS document has no specification');

  const res = doc.apply([
    {
      kind: 'facet.add',
      opId: crypto.randomUUID(),
      payload: {
        specId: spec.id,
        section: 'requirements',
        facetId: crypto.randomUUID(),
        facet: {
          type: 'property',
          propertySet: { kind: 'equals', value: 'Pset_DoorCommon' },
          baseName: { kind: 'equals', value: 'FireRatng' },
        },
      },
    },
  ]);
  if (!res.ok) console.log(res.errors[0].code, res.errors[0].candidates[0]?.value); // GATE-PROP-001 FireRating

  for (const d of doc.lint()) console.log(d.code, doc.pathOf(d.nodeId), d.message);
  const updated: string = doc.write(); // throws, with the reason, if the writer refuses the document
  console.log(updated.length);
} finally {
  model.close();
}
```

## Explicit property declarations

The SDK's `bim.mutate.setProperty(ref, psetName, propName, value, dataType?)` accepts an optional IFC `IfcValue` defined type. Use the EXPRESS name, for example `IfcThermalTransmittanceMeasure` or `IfcLabel`. The shared schema registry validates membership, scalar value compatibility, declared numeric domains, and string width before writing. Invalid or unknown declarations throw; an integer JavaScript value can still declare a real-valued IFC measure.

```js
const wall = bim.query().byType('IfcWall').toArray()[0];
if (wall) {
  bim.mutate.setProperty(wall.ref, 'Pset_WallCommon', 'ThermalTransmittance', 1, 'IfcThermalTransmittanceMeasure');
}
```

The declaration survives the effective property overlay, collaboration mirror/peer application, and IFC export/reimport. Without `dataType`, the existing string/boolean/integer/real inference remains unchanged. This optional argument belongs to the direct SDK and CLI `eval`/`run` API; the sandbox script bridge retains its existing four-argument contract.

## Renaming a property set with pending edits

A property set is renamed by writing its `Name`: `bim.store.setPositionalAttribute(set, 2, name)` (`Name` is index 2 on `IfcPropertySet` and `IfcElementQuantity`) or `bim.mutate.setAttribute(set, 'Name', name)`. Pending edits to the members of the set follow it to the new name.

Since `@ifc-lite/sdk` 15.0.0 both calls throw `SetRenameConflictError` if a pending edit or deletion would land in another set. That is the case when the element already has a set with the new name and that set holds the same member. The call throws before it writes, so the set keeps its name and the pending edits stay as they were. A rename with no pending edit to a member of the set, and a rename to a name that no other set of the element uses, are not affected.

Catch the error and choose another name, or undo the edit to the member it names and rename again:

```typescript
import { SetRenameConflictError } from '@ifc-lite/mutations';
import type { EntityRef } from '@ifc-lite/sdk';

/** Rename a property set and return the name it ended up with. */
function renameSet(set: EntityRef, name: string, fallback: string): string {
  try {
    bim.store.setPositionalAttribute(set, 2, name);
    return name;
  } catch (error) {
    if (!(error instanceof SetRenameConflictError)) throw error;
    console.warn(`#${error.entityId} already has "${error.memberName}" in another "${error.newName}" set`);
    bim.store.setPositionalAttribute(set, 2, fallback);
    return fallback;
  }
}
```

The error names the element (`entityId`), the set (`setId`), `memberName`, `oldName`, `newName` and `kind` (`'property'` or `'quantity'`). It is exported from `@ifc-lite/mutations`; [Changing a set record's Name](mutations.md#changing-a-set-records-name) describes the rule. A context connected through a transport (`createBimContext({ transport })`) receives a plain `Error` with the same message, which begins with `Cannot rename property set` or `Cannot rename quantity set`. Test the message there: the class and its fields do not cross the transport.

Upgrading from 14.x: a script that edits or deletes properties and then renames their set needs the `try`/`catch` above. Nothing else changes.

## Native Review normalization

`@ifc-lite/sdk/review` contains the pure finding and coordination-card
normalization used by the viewer. Hosts supply their actual native reports and
model lookup functions; these helpers do not run an analysis, edit a model,
create an artifact or make a human decision. Validation statuses and BCF topic
statuses remain native facts. A historical resolution candidate remains a
candidate.

`clashFindings` preserves native clash statuses and revision coverage: stale or
truncated runs cannot establish that a historical clash disappeared.
`clashGlobalId` separates the IFC GlobalId from an occurrence suffix, while
`clashOccurrenceKey` retains both model-qualified occurrences. Discipline
candidates from `clashDisciplineCandidates` are hints, not responsibility
assignments. `savedValidationFacts` projects actual saved IDS failure rows;
saved evidence remains historical and incomplete, and callers supply any
current re-examination outcomes. These helpers share the viewer's existing
behavior and do not verify portable source identity.

```ts
import { snapshotFrom, validationFindings, type ReviewModel } from '@ifc-lite/sdk/review';
import type { ValidationReport } from '@ifc-lite/ids';

function nativeValidationReview(report: ValidationReport, models: readonly ReviewModel[], stale: boolean) {
  return snapshotFrom([{ kind: 'validation', collect: currentModels =>
    validationFindings({ report, stale }, currentModels) }], models);
}
```

A native validation run that evaluates fewer applicable elements than it
found carries an explicit incomplete/truncated gap. Omitting passing detail
rows from an otherwise fully evaluated run does not imply incomplete coverage.
A failed collector contributes an explicit `failed` entry. Missing native
inputs are not a completed clean analysis; the host must report their source
availability separately. Existing viewer card keys use a model name and IFC
GlobalId and refuse ambiguous loaded owners. Those display/navigation keys
are not proof of source-byte identity or portable captured-run provenance.

## Running scripts from the CLI

See [CLI `eval`](cli.md#eval-evaluate-expressions) and [CLI `run`](cli.md#run-execute-scripts) for the full command reference.

### `eval` — one-liners

`ifc-lite eval` evaluates a single JavaScript expression with `bim` in scope:

```bash
# Count walls
ifc-lite eval model.ifc "bim.query().byType('IfcWall').count()"

# List storey names
ifc-lite eval model.ifc "bim.storeys().map(s => s.name)"

# Per-entity evaluation: --type binds `ref` and `entity` to each match
ifc-lite eval model.ifc "bim.quantity(ref, 'GrossSideArea')" --type IfcWall --limit 3
```

With `--type`, the expression runs once per matching entity with `ref` (the entity reference) and `entity` in scope; without it, the expression runs once with `bim`. `--type` takes a comma-separated list, and `--limit` caps the matches it evaluates. Simple statements separated by `;` also work: end with an expression to return its value, or use an explicit `return`. Add `--json` for machine-readable output. Like `run`, `eval` accepts `--viewer <port>` to stream `bim.viewer.*` calls to a running viewer.

### `run` — script files

`ifc-lite run` executes a `.js` file with `bim` and `console` available:

```bash
ifc-lite run analysis.js model.ifc

# Stream bim.viewer.* calls to a running `ifc-lite view` instance
ifc-lite run paint.js model.ifc --viewer 3456
```

```js title="analysis.js"
const walls = bim.query().byType('IfcWall').toArray();
console.log(`Found ${walls.length} walls`);

for (const wall of walls) {
  const isExternal = bim.property(wall.ref, 'Pset_WallCommon', 'IsExternal');
  console.log(`  ${wall.name}: external=${isExternal ?? 'unknown'}`);
}
```

!!! warning "`eval` and `run` are not sandboxed"
    The CLI `eval` and `run` commands execute your code directly in the Node
    host (via `new Function`), with full access to the machine. They are meant
    for **your own** scripts and trusted LLM-generated snippets on your own
    files. To run **untrusted** code, use the sandbox below. Pointing `--viewer`
    at a running viewer streams `bim.viewer.*` calls to it in real time.

## Discovering the API for LLM tooling

`ifc-lite schema` dumps the scriptable API as JSON so an LLM (or you) can discover methods before writing code:

```bash
ifc-lite schema              # full schema with params and return types
ifc-lite schema --compact    # names and descriptions only
```

The full `ifc-lite schema` dump lists the root `bim` methods and 14 entries for `model`, `query`, `viewer`, `mutate`, `store`, `lens`, `create`, `files`, `schedule`, `structural`, `cost`, `clash`, `ids` and `export`. It includes parameters, return types and usage hints where available. The root and `bim.query().byType('IfcWall').toArray()` reflect the direct SDK. Other entries use sandbox signatures. Check the SDK before using them in `eval` or `run`. For IDS XML use `await bim.ids.validateModel(xml)` there and `await bim.ids.validate(xml)` in the sandbox. The dump omits sandbox-only `ui`, `network` and `semantic`. If the full schema cannot load, the CLI warns, prints a reduced schema and exits with code 1. See [Using with LLM Terminals](cli.md#using-with-llm-terminals) for the wider agent workflow.

### IFC 5D cost data

`bim.cost` reads the canonical cost graph, including pending edits in the session's mutation overlay by default (pass `{ includeMutations: false }` to read the file on disk as-is).
References are model-qualified and evaluated amounts remain decimal strings:

The example below uses the canonical fixture at
`tests/models/cost/buildingsmart-cost-composition.ifc` (fetch it with
`pnpm fixtures`), which contains the `External wall total` item.

```ts
import { readFile } from 'node:fs/promises';
import { openModel } from '@ifc-lite/sdk/headless';

const model = await openModel(await readFile('tests/models/cost/buildingsmart-cost-composition.ifc'));
try {
  if (model.report.completeness !== 'complete') throw new Error('Incomplete record scan');
  const graph = model.bim.cost.data();
  const total = graph.CostItems.find(item => item.Name === 'External wall total');
  if (!total) throw new Error('Expected cost item "External wall total"');
  const result = model.bim.cost.evaluateItem(total.ref, { Precision: 34 });
  console.log(result.Amount, result.Currency, result.Diagnostics);
} finally {
  model.close();
}
```

`CostValues`, `CostQuantities`, relationships, and diagnostic references all
use `{ modelId, expressId }`. Pending edits are applied by default; pass
`{ includeMutations: false }` to read the source as on disk.

## The sandbox

`@ifc-lite/sandbox` runs scripts in an isolated **QuickJS-in-WASM** interpreter, the mechanism the viewer and the [extension system](extensions.md) use to run untrusted code safely. Each sandbox gets a fresh QuickJS context; the `bim` API is rebuilt inside it, gated by permissions; and TypeScript is transpiled to JavaScript before execution.

```ts
import { Sandbox } from '@ifc-lite/sandbox';

const sandbox = new Sandbox(bim, {
  permissions: { query: true, mutate: false }, // read-only by default
  limits: { memoryBytes: 64 * 1024 * 1024, timeoutMs: 30_000 },
});
await sandbox.init();
const result = await sandbox.eval(`bim.query.byType('IfcWall').length`);
console.log(result.value, result.logs, result.durationMs);
```

Or reach it through the SDK as `bim.sandbox.eval(script, config)`, which returns the same `ScriptResult` (`value`, captured `logs`, `durationMs`).

The `limits.maxDumpDepth` setting controls nesting in bridge arguments, captured console arguments, and returned values. The root is depth zero. The default and maximum are 64. A limit of zero permits scalars and empty containers. A settled promise uses one level for its fulfillment value or rejection reason. Values over the limit raise a script error. If upgrading a script that transfers deeper values, flatten them or split them into smaller bridge calls, log entries, or results.

**When `eval()` throws.** It rejects with a `ScriptError` (carrying `message`, `logs` and `durationMs`) for a throw in the script's main body, for a CPU timeout, and — since the fix in #2078 — for a script whose entry point is `async` and whose returned promise **rejects** after its first `await`. That last case previously *resolved*: the main body had succeeded, so the rejection came back as ordinary data in `result.value` (`{ type: 'rejected', error: … }`) and a failed script looked like a clean pass. If you upgrade across that change and were relying on `eval()` resolving, you will start seeing the error propagate.

One case is still **not** reported: a rejection in a promise the script never hands back — `run(); 'started'` rather than `return run()`. There is no handle to inspect, and quickjs-emscripten exposes no host rejection tracker, so nothing observes it.

**When `dispose()` throws.** The same unawaited shape has a second failure mode: if that detached job exhausts the memory limit, it leaves objects orphaned on QuickJS's GC list and upstream `JS_FreeRuntime` asserts, so teardown comes back as an emscripten abort — a `SandboxAbortError` from `dispose()` ([#1922](https://github.com/LTplus-AG/ifc-lite/issues/1922)). The `eval()` that caused it resolved normally, so **teardown is the only place that run's failure is observable**: settle a run's outcome *after* disposing it, not before, or you will report a clean result for a script that died.

The abort poisons the whole WASM module, not just the one sandbox. The package retires it and builds the next sandbox on a fresh instance — a few milliseconds, no page reload, and nothing to do for the common case where a sandbox is created per run.

A host that keeps **one sandbox alive across many runs** — an extension runtime, a REPL — does have something to do. Its sandbox may be sitting on a module that some *other* sandbox's abort retired. It still executes scripts, but emscripten's abort latch is per module and has already fired on it, so its own teardown can no longer report a failure and it will silently leak. `Sandbox.moduleRetired` is that signal; the contract is to discard, not to reuse:

```ts
import { createSandbox, type Sandbox, type SandboxConfig } from '@ifc-lite/sandbox';

async function ensureLiveSandbox(sandbox: Sandbox, config: SandboxConfig): Promise<Sandbox> {
  if (!sandbox.moduleRetired) return sandbox;
  sandbox.dispose();
  return createSandbox(bim, config); // fresh module, no page reload
}
```

Check it while the sandbox is live: `dispose()` releases the module reference, after which `moduleRetired` reads `false`. The process-wide `isSandboxRuntimeAborted()` is a diagnostic — latched for the process lifetime — not a health check; a `true` does not mean scripting is dead.

**Permissions** gate which namespaces the script can touch (`model`, `query`, `viewer`, `mutate`, `store`, `lens`, `export`, `files`, `ui`, `network`). The defaults are read-only and offline: `mutate`, `store` and `network` are off, everything else on. `network` gates `bim.network.*`; a host enables it only for a graph that holds a `network.fetch:*` grant, and each call is still checked against that grant's host list. **Limits** cap resources, defaulting to 64 MB heap, a 30-second timeout, and a 512 KB stack. A namespace whose permission is disabled is simply not built on the sandboxed `bim` handle, so a script cannot call what it was not granted.

### Sandboxed vs. direct

| Path | Runtime | Isolation |
|------|---------|-----------|
| `ifc-lite eval` / `ifc-lite run` | Node host, `new Function` | None, full host access |
| `bim.sandbox.eval` / `@ifc-lite/sandbox` | QuickJS-in-WASM | Permissions + memory/CPU/stack limits |
| [Extensions](extensions.md) | QuickJS-in-WASM | Capability-gated bundle sandbox |

Use the direct path for your own scripts; use the sandbox when the code comes from somewhere you do not fully trust.

## Open a headless model

Import `openModel` from `@ifc-lite/sdk/headless` to use STEP or IFCZIP bytes without importing MCP or constructing a backend. In Node, pass a Buffer from `readFile`; in a browser, pass fetched bytes. The factory performs no file/network I/O and initializes no renderer or geometry runtime.

Start with the [wall reader](https://github.com/LTplus-AG/ifc-lite#parse-an-ifc-file)
or [Edit a copy and verify it](developer-workflows.md#edit-a-copy-and-verify-it) for complete scripts.
Pass optional `{ modelId, modelName }` to `openModel` to name the session.
`bim.properties(ref)` and `bim.quantities(ref)` read the occurrence.
Check `bim.typeProperties(ref)?.properties` and `.quantities` for inherited entries.
Search every matching occurrence set before consulting the type.

The returned `store` is the parsed source snapshot; use `bim` for reads that include pending edits. References carry the session's `modelId` and a model-local `expressId`; IFC `GlobalId` values have a different identity role. Backend reads, edits and explicit query scopes reject a different model ID, even when two sessions contain the same EXPRESS IDs. [`parseModel`](parsing.md#load-step-data-without-a-viewer) documents the scan report: complete record scanning is not schema or geometry validation.

!!! note "Web pages: what Vite needs"
    - **Vite 8:** also run `npm install @ifc-lite/sandbox`. Releases up to SDK 16.0.0 refer to that package without declaring it, so without it the development server and `vite build` stop with `failed to resolve import "@ifc-lite/sandbox"`. This applies to `@ifc-lite/sdk` and `@ifc-lite/sdk/headless`.
    - **Vite 7:** use the `vite.config.ts` from the [quick start](quickstart.md#2-or-add-to-existing-project). Without `worker: { format: 'es' }`, `vite build` stops with `Invalid value "iife" for option "worker.format"`.

Use `model.capability('store.roomCommand')` before offering a backend operation. `supported` describes an implemented/configured method, not guaranteed success for every input or environment. Unavailable calls through this session throw `UnsupportedOperationError` with code `UNSUPPORTED_OPERATION`, operation and reason. Data-only sessions do not silently accept viewer commands. Advanced hosts can supply Room/Align geometry providers through `options.backend`; MCP supplies its existing native providers to the shared `HeadlessBackend`.

`close()` is idempotent and clears preparation caches. Capability checks then report unsupported with a closed-session reason. Retained backend queries and mutation namespaces then throw `HeadlessSessionClosedError` with code `SESSION_CLOSED`. In-flight injected geometry preparation rechecks the session before it can commit. Closing does not revoke the returned source store or pure helpers that operate on caller-supplied data. Existing MCP constructors and embedded/remote SDK entry points retain their behavior.

The CLI and MCP compose the shared `@ifc-lite/sdk/headless` implementation. Query reads, pending mutations, standard exports, and model identity checks share one implementation. CLI-specific authoring, schedules, spaces, and energy exports remain host adapters; explicit aliases preserve its existing model-ID spellings.

## Georeferencing

`bim.georef` reads and writes a model's georeferencing on headless contexts (`openModel`, the CLI, MCP). IFC4 and IFC4X3 get `IfcProjectedCRS` + `IfcMapConversion` (IFC4X3 with `FactorX/Y/Z`: `IfcMapConversionScaled`); IFC2X3 gets the `ePSet_MapConversion` / `ePSet_ProjectedCRS` property sets on IfcSite (updates preserve an existing host). A write is held in the session and lands in the file with the next `bim.export.ifc()`.

This example requires a model whose declared project length unit is **metres** and **real survey values** for your site (for a model in another unit such as millimetres, set `Scale` to the project-to-map unit ratio multiplied by the survey scale factor):

```typescript
import { readFile, writeFile } from 'node:fs/promises';
import { openModel } from '@ifc-lite/sdk/headless';

const model = await openModel(await readFile('model.ifc'));
try {
  if (model.report.completeness !== 'complete') throw new Error('Incomplete or unknown scan');
  if (model.store.lengthUnitSource !== 'declared' || model.store.lengthUnitScale !== 1) {
    throw new Error('This example requires declared metre project units');
  }
  const result = model.bim.georef.set({
    ProjectedCRS: { Name: 'EPSG:2056', GeodeticDatum: 'CH1903+', VerticalDatum: 'LN02', MapUnit: 'METRE' },
    MapConversion: { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 400, Scale: 1 },
    rotationDegrees: 12.5,
  });
  console.log(result.mapUnit, result.notes);
  model.bim.georef.update({ MapConversion: { OrthogonalHeight: 401 } });
  console.log(model.bim.georef.get().MapConversion);
  await writeFile('georeferenced.ifc', model.bim.export.ifc(), { flag: 'wx' });
} finally {
  model.close();
}
```

Writes fail closed and throw a `GeoreferencingError` whose `code` says why and whose `missing` names the inputs that would let it proceed:

- No CRS, map unit, scale or factor is assumed. `ProjectedCRS.MapUnit` must be given, or come from an IfcProjectedCRS of the same `Name` being replaced or updated whose unit the reader resolved (`result.mapUnit.source` says which); the writer supports metres with any SI prefix, `INCH`, `FOOT`, `YARD`, `MILE`, `US SURVEY FOOT` and the survey units of the EPSG dataset by name (such as `Clarke's link`).
- A model without an `IfcGeometricRepresentationContext` (the map conversion's `SourceCRS`) is refused; for IFC2X3, a model without exactly one IfcSite.
- `set` on a georeferenced model is refused unless `replace: true`, which removes the existing map conversions, CRSs and their `IfcWellKnownText` and writes one map conversion (for the 3D `Model` context); `result.notes` names any other context that loses its conversion.
- Contradictions are refused: an angle and an `XAxisAbscissa`/`XAxisOrdinate` vector that disagree, half a vector, factors outside FILE_SCHEMA `IFC4X3` / `IFC4X3_ADD2`, unknown keys, factors on a plain `IfcMapConversion` (use `set` with `replace`), or an `update` that renames the CRS while keeping the old datum or unit.

`get()` reports EXPRESS attribute names plus `rotationDegrees`, `source`, `storage` and `pending`. `readGeoreferencing(store)` gives the same shape for a parsed store without a session. `set`/`update` leave IfcSite `RefLatitude`/`RefLongitude` untouched and say so in `notes`; `setSite({ RefLatitude, RefLongitude, RefElevation })` writes them (decimal degrees, written as `IfcCompoundPlaneAngleMeasure`; RefElevation in project length units), as one undo step. `remove()` deletes the georeferencing: map conversions, CRSs and, for IFC2X3, the ePSets.

`check()`, `planFixes()` and `fix()` are the georeferencing doctor: what is wrong, which fixes the write API can apply, and applying them. See [Georeferencing](georeferencing.md).

## Embedding programmatically

Host adapters can reuse the live-overlay query implementation from `@ifc-lite/sdk/headless`: `createQueryAdapter` accepts the parsed store, model ID and getters for the current pending overlay and mutation view. `overlayFromView` derives that overlay from an existing `MutablePropertyView`. CLI and MCP consume these SDK-owned readers, so source records, queued creations, deletions, retypes and relationships share one query implementation. No renderer or geometry runtime is initialized by the read adapter.

Create a `BimContext` yourself with `createBimContext`. It needs either a local `backend` (viewer-embedded) or a `transport` (connected to a running viewer):

```ts
import { createBimContext } from '@ifc-lite/sdk';

// Local mode: drive an in-process backend
const bim = createBimContext({ backend: myLocalBackend });
const wallCount = bim.query().byType('IfcWall').count();

// Remote mode: talk to a running viewer over a transport
const remote = createBimContext({ transport: myBroadcastTransport });
remote.viewer.colorize(refs, '#ff0000');
```

In remote mode `bim.viewer.*` calls are forwarded to the connected viewer, which is exactly how `ifc-lite run script.js model.ifc --viewer <port>` works under the hood. For the full type surface, see the [`@ifc-lite/sdk` README](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/sdk) and the [TypeScript API reference](../api/typescript.md).

### Exporting the whole model vs. a subset

`bim.export.ifc(refs, options)` reads its first argument as an isolation filter,
and the *absence* of that argument is what asks for the whole model:

```ts
bim.export.ifc();                                   // no filter: the whole model
bim.export.ifc(bim.query().byType('IfcWall').refs()); // only the walls (plus their reference closure)
```

An **empty array is not the same as no argument**. It means a filter that
matched nothing, and it is refused:

```ts
const refs = bim.query().byType('IfcNonExistentType').refs(); // []
bim.export.ifc(refs); // throws: the isolation filter matched nothing
```

An empty array used to mean "no filter", so a query that matched nothing
silently exported every entity in the model and reported success. The release
that changed this is the `@ifc-lite/sdk` major carrying issue #4738 in its
changelog; before it, the refusal above did not happen. A call that used the
empty array to mean the whole model, `bim.export.ifc([], options)`, becomes
`bim.export.ifc(undefined, options)`.

The same distinction holds in a sandboxed script (`bim.export.ifc()` with no
arguments) and behind the CLI's `--format ifc`, which refuses a zero-match
`--type`/`--where`/`--storey`/`--limit` rather than exporting everything.

### Warnings of an IFC export

An export can leave out or change a value that the target schema cannot hold. In the
headless SDK, pass `onWarnings` to receive those messages:

```ts
bim.export.ifc(undefined, {
  onWarnings: (warnings) => console.log(warnings.join('\n')),
});
```

Without it, the headless SDK prints each message with `console.warn`.

`onWarnings` does not exist in a script that runs in the viewer. There the export
shows a notice and prints each message to the browser console. `ifc-lite export`
prints them to stderr.

The messages also name a value that was saved without its unit. A sandboxed script
finds them in its log at level `warn`. Another host of the sandbox can receive them
through `onExportWarnings` in the sandbox configuration. The MCP tools that write a
file return them as `warnings`.

### Textured IFC exports in the web viewer

The viewer's `bim.export.ifc(refs, options)` returns IFCZIP `Uint8Array` bytes
when retained texture images accompany the exported model or subset. Its existing
return type remains `string | Uint8Array`; do not decode archive bytes as STEP
text. Supplying an `.ifc` download filename automatically changes it to
`.ifczip` with ZIP MIME type. Untextured exports retain their ordinary STEP
content. This packaging belongs to the web viewer adapter; other SDK backends
provide their own resource packaging.

### Canonical structural profiles

Sandbox `bim.store.addColumn`, `addBeam` and `addMember` accept the same
parameterized `Profile` union as the typed SDK. A supplied `Profile` replaces
the rectangular Width/Depth or Width/Height inputs; column Height and element
placement remain required. Profile dimensions keep their IFC names and use
metres. The shared builder validates the actual profile before committing.
Ordinary creation through the viewer SDK records the complete authored graph,
so one Undo removes auxiliary placement, profile and containment records too.

### Align loaded elements

`await bim.store.alignElements(modelId, reference, targets, mode)` aligns current
native mesh edges or centres in one storey workplane. Modes are `left`, `centre`,
`right`, `top`, `middle` and `bottom`. It derives bounds from fresh owning-model
geometry and records one atomic Undo batch. A selected host governs its placement dependants, which move once, and
joined neighbours follow. Stale geometry, unavailable native geometry, unsafe
shared placements, incompatible hosted/joined shifts, or a reference that would
move with a target refuse without partial IFC writes. Supply the owning model
ID when federated; lengths are IFC storey-local metres.

### Generic groups

`bim.store.addGroup`, `readGroup`, `updateGroup`, and `removeGroup` author exact
`IfcGroup` records in IFC4/IFC4X3. Each member pins its owning `modelId`, native
`expressId`, and current `GlobalId`. Pass the complete intended `RelatedObjects`
list on every create/update; an explicit `[]` clears membership. An update or
delete also requires the complete current snapshot returned by `readGroup`.

```ts
import type { BimContext, GroupStoreIdentity } from '@ifc-lite/sdk';

function createInspectionGroup(bim: BimContext, member: GroupStoreIdentity) {
  const group = bim.store.addGroup(member.modelId, {
    Name: 'Inspection group', RelatedObjects: [member],
  });
  const expected = bim.store.readGroup(group);
  bim.store.updateGroup(expected, {
    Description: 'Ready for inspection', RelatedObjects: [member],
  });
  return group;
}
```

Updates preserve the group and reuse an existing exact membership relationship.
Deleting a group preserves its member objects and other group memberships;
shared incoming memberships are rewritten safely. Other incoming dependencies,
ambiguous/deleted identities, specialized assignment semantics, and exceeded
graph budgets refuse the whole edit. The viewer records one native Undo batch.
Replacement refuses typed `RelatedObjectsType` assignments and consolidation
of assignments with distinct OwnerHistory, Name or Description. Their separate
semantics cannot be represented by this complete-member-list update; reading
and safe deletion remain supported.
Specialized Structural groups retain their separate authoring methods.

## Native Review capture lifecycle

The Review leaf's `NativeReviewCaptures` and `readNativeReview` serve actual
native hosts. A host supplies `NativeReviewModel` handles with the real source,
owner/store identity, read-only GlobalId lookups and current overlay revision.
`begin` captures source and definition proof before evaluation; `finish` retains
the native report; `readNativeReview` produces the common bounded native host read.
Captures with unavailable proof refuse explicitly, and partial overlays cannot
confirm complete effective-state coverage. These live captures are distinct
from portable saved facts; see the lifecycle contract below.

Capture start and projection take a callback that enumerates the current host-owned models and a live permission predicate. They revalidate every captured owner, store, source, mutation view and monotonic revision after all awaited hashes. The bounded projection runs synchronously inside that final check. `presentationComplete` describes response clipping; `nativeCoverageComplete` describes the retained native runs, including their freshness and evaluation coverage.

A native host that resolves Flow credentials calls `enrollCredentials` with only
its already authorized values before execution. Credentials remain in bounded
owner-local memory; `begin`, `finish` and `read` refuse sensitive capture/envelope
content. `acceptsEvidence` also guards the final card projection's current display
metadata. Exceeding the credential bound fails the owner closed without dropping
previously known values. Concurrent `begin` calls reserve pending capacity before proof work and recheck ownership and permission synchronously after hashing.

Successful reruns replace the same producer/definition/full-source ownership context only after settlement. Relative ordering follows operation initiation, before proof hashing; older asynchronous completion cannot replace newer success or clear a newer refusal. Producer failure or cancellation releases its pending reservation. A proven newer failed attempt keeps earlier matching facts under their original run ID and completion time as historical, incomplete evidence, including when the older proof completes after the newer failure. If that failure proof is replaced by a later operation before an older pending proof can establish exact context equality, the older capture is conservatively omitted as `capture-bound`, with unknown historical coverage instead of a guessed match. `latestAttempt` reports the latest operation outcome and its proof when available; failure before proof does not invent a matching definition or source identity. A later genuine operation can recover transient refusal.

Distinct contexts use bounded oldest-settled retention. Eviction sets `retention.inventoryOmitted`; omitted historical run counts remain unknown. `bounds.knownFindingsScope` is `retained-current-contexts`, so retained row counts never claim a complete historical inventory. If an older proof-pending operation outlives eviction of potentially newer context evidence, its later capture is conservatively refused as `capture-bound`; its independent native report remains intact. This uncertainty uses only a flag on the bounded pending record; `retention.captureRefusal` discloses the resulting `capture-bound` omission without relabelling a newer successful operation. Reads do not change retention or analysis state. If a retained context is replaced or evicted while a read awaits its source proof, that read returns `capture-bound` unavailability rather than claiming older rows as current; a later read can project the newer facts.

Native Review bounds separate `presentationComplete` (all retained rows and text fit the response limits) from `nativeCoverageComplete` (the retained native runs are complete and fresh, with no omitted capture inventory). A complete presentation can still describe a stale or partially evaluated run. Both checks use current model ownership and permissions after source hashing; access revoked during that await suppresses the entire captured target envelope.


Hosts must call `abandon(token)` when native evaluation throws, and use `abandon(token, "aborted")` on cancellation before rethrowing the original failure. `begin` releases refused proof reservations itself. Successful completion calls `finish(token, report)` exactly once. Credential overflow remains a permanent owner-local security refusal; ordinary source, ownership, permission, producer, or capacity failure does not disable later genuine capture attempts.

Native Review `modelIds` selects whole captured target sets independently of current authorization. A wholly permitted capture outside the request is omitted; a capture spanning requested and excluded models is refused as a whole. Permission revocation remains fail-closed after source hashing. Hash reuse follows the actual source object, including models that share a host owner. An older delayed proof cannot revive a newer same-context capture after retention eviction.

Native capture admission and portable reads share the existing text budget: object-property names and string values both count toward 1,048,576 UTF-16 code units, with a 16,384 UTF-16 code-unit limit per key or value. A report that exceeds it is refused as `capture-bound` at native `finish`; the independent analysis report is retained by its producer, and the Review capture records unknown inventory rather than silently truncating it.

### Portable report contracts

The Review entry point shares the viewer's existing `SavedAnalysisRun` and
`SavedValidationReport` contracts. Use `decodeSavedAnalysisRun` or
`validateSavedReport` to validate an imported payload; use
`bindSavedAnalysisModels` with actual source, edit, and placement evidence to
bind a saved analysis scope. Full-content source hashes remain distinct from
legacy sampled fingerprints. A valid payload remains historical evidence:
validation does not make its execution attested, its freshness current, or its
manual answers the result of a native evaluation. The codecs perform no save
or model mutation.


For supplied history, pass `createNativeReviewIdentityTable(store)` with each
`NativeReviewModel` and call
`readPortableReview(captures, liveModels, request, allowed)`. The request accepts
`savedAnalysisRuns` and `savedValidationReports`. The reader verifies full source
SHA-256 and duplicate-checked identity columns under current owner, revision and
permission leases. Legacy or ambiguous evidence remains explicitly unbound.
`records` retains original bounded native facts; `bindings` describes identity
proof separately. Imported findings stay historical and not evaluated, with
incomplete native coverage. No analysis, editor, persistence or scene mutation
is performed.

Supplied-history binding leases the whole requested model catalog, but an unrelated source-free, edited, or identity-less peer does not erase other records. Such a peer cannot bind history; its records remain historical and explicitly unbound. Every source-bearing peer still participates in full-hash collision checks, including edited or identity-less peers, so an identical-source peer cannot be silently excluded to invent unique ownership. Catalog membership, source, revision, identity references and permissions are rechecked after awaits. Existing source-byte, identity-row, credential and work bounds still apply to the scoped catalog; `modelIds` explicitly narrows that scope. Invalid counts, source-read failures, duplicate hashes and changed leases remain whole-read refusals.

Portable `bounds` describe the supplied finding inventory, while cards and totals describe only the visible rows. A zero row limit retains the original records and reports hidden findings. Saved omissions, source gaps, truncated clash/IDS evaluation, or missing failed detail keep complete inventory and omission counts unknown and `presentationComplete` false; imported evidence never establishes complete native coverage.
Non-IDS saved report kinds retain their original records but expose `unsupported-kind` binding and no projected findings; a matching model source alone does not certify manual element identity or evaluation.

### Authored base quantities

Headless SDK sessions (including CLI and MCP) derive wall, slab, roof, column and beam base quantities from live session-authored geometry. Read them with `bim.quantities(ref)`; `bim.export.ifc` includes the same values in IFC4, IFC2X3 and IFC4X3. Existing loaded quantity sets retain precedence and are not refreshed.

Custom mutation-view hosts can call `configureAuthoredQuantityReader(dataStore, mutationView)` from `@ifc-lite/create` to install the same source-first reader. An optional third argument supplies the host's source quantity reader. User quantity edits and deletions apply above these derived values.

### Structural surfaces and connections

The in-store create API provides `addStructuralSurfaceMemberToStore`,
`addStructuralCurveConnectionToStore`, and `addStructuralSurfaceConnectionToStore`.
The SDK exposes them as `bim.store.addStructuralSurfaceMember`,
`bim.store.addStructuralCurveConnection`, and `bim.store.addStructuralSurfaceConnection`,
each taking `(modelId, storeyExpressId, params)`, like the existing curve member builder.
The SDK backend and direct builders support IFC2X3, IFC4 and IFC4X3.
Each `bim.store` method throws on a backend that does not implement it.

Surface builders take `Boundary`, an ordered list of at least three distinct,
coplanar points in storey-local metres that does not cross itself. Points off the
plane by up to a millionth of the face size (never less than 1 µm) are snapped onto it. They write planar
`Face` topology whose normal follows the boundary's winding.
The member also accepts `PredefinedType` and optional positive `Thickness` in metres.
Curve connections take `Start` and `End` and write `Edge` topology, with optional
`Axis` for IFC4 or `AxisDirection` for IFC4X3: the connection's local z direction in
storey coordinates, not parallel to the edge. It defaults to storey up, or +X for an
edge within about 2.5 degrees of vertical. IFC2X3 has neither axis attribute and
refuses either parameter.

Connections accept `BoundaryCondition`: edge conditions use
`TranslationalStiffnessByLengthX/Y/Z` and `RotationalStiffnessByLengthX/Y/Z`;
face conditions use `TranslationalStiffnessByAreaX/Y/Z`. Components accept numbers
in the model's stiffness units or booleans (`true` fixed, `false` free).
IFC2X3 emits plain measures under its `LinearStiffness*` attribute names,
using -1 and 0 for fixed and free. IFC4 and IFC4X3 emit typed SELECT members.
Use the existing structural relationship builders to connect and group the items.


Structural members accept `Type: 'IfcStructuralCurveMemberVarying'` or
`Type: 'IfcStructuralSurfaceMemberVarying'` on their existing builders.
IFC2X3 varying surfaces also require `SubsequentThickness` (at least two positive
thicknesses in metres) and `VaryingThicknessLocation` (an existing `IfcShapeAspect` id).
The builder copies the aspect and its point representations into the new member
without re-parenting the original. The aspect must supply one representation per
thickness value, including the initial thickness. Referenced point resources stay shared.
These two attributes are refused in IFC4 and IFC4X3, where they do not exist.
Point connections accept `BoundaryCondition.WarpingStiffness` to emit
`IfcBoundaryNodeConditionWarping`, with the same fixed/free/measure convention.

`connectStructuralMemberToConnectionInStore` accepts an optional options argument
following its random source. The SDK's `bim.store.connectStructuralMemberToConnection`
accepts the same options after the two endpoint ids. `AdditionalConditions` chooses
`IfcFailureConnectionCondition` or `IfcSlippageConnectionCondition` using `Type` and
exact EXPRESS component names; unknown condition attributes are refused before mutation.
`ConnectionConstraint` supplies `PointOnRelatingElement`,
optional `PointOnRelatedElement`, and `EccentricityInX/Y/Z` in native model units;
it emits `IfcConnectionPointEccentricity` and `IfcRelConnectsWithEccentricity`.
The relationship owns these fresh resources. In IFC2X3,
`bim.store.connectStructuralElement(modelId, RelatingElement, RelatedStructuralMember)`
creates the physical-to-analytical link; other schemas refuse it.

Point reactions accept `AppliedLoad.Type` of `IfcStructuralLoadSingleForceWarping`
(with `WarpingMoment`) or `IfcStructuralLoadSingleDisplacementDistortion`
(with `Distortion`), alongside their inherited components in native model units.
IFC2X3 linear and planar action builders accept `VaryingAppliedLoadLocation`
(an existing `IfcShapeAspect` id) and `SubsequentAppliedLoads` (existing load ids).
Linear actions require at least one subsequent load; planar actions require two.
Their SDK methods forward these options unchanged. IFC4+ refuses these attributes.

In IFC4 and IFC4X3, `bim.store.addStructuralLoad(modelId, params)` authors reusable
resources. `Type: 'IfcStructuralLoadConfiguration'` takes nonempty `Values` (existing
load/result ids), and optional `Locations` (one or two native length coordinates per
value). `Type: 'IfcSurfaceReinforcementArea'` takes `SurfaceReinforcement1/2`
(two or three nonnegative native length values) and/or nonnegative `ShearReinforcement`.
`bim.store.addStructuralCurveAction(modelId, params)` accepts an `AppliedLoad` id,
including a configuration, and an optional `PredefinedType` such as `LINEAR`.
The direct equivalents are `addStructuralLoadToStore` and
`addStructuralCurveActionToStore`. References supplied to these builders are borrowed.


Varying action station aspects must contain one shape representation per load,
including the initial `AppliedLoad`. IFC2X3 varying surfaces require the initial
`Thickness` as well as their subsequent thicknesses. Configuration `Locations`
must be unique. Curve actions enforce the distribution's sample shape: `LINEAR`
uses two samples, `POLYGONAL` at least three, and `DISCRETE` at least two;
every curve-action configuration uses matching, ascending one-dimensional locations
and a single load type, including omitted, `NOTDEFINED`, or `USERDEFINED` distributions.
Curve actions accept linear-force and temperature loads; point-force and
point-displacement samples require `DISCRETE` configurations. Planar-force and
reinforcement resources cannot be used as curve loads. `CONST`, `SINUS`, and `PARABOLA` accept
individual loads rather than configurations.

For direct action builders borrowing imported configurations or station aspects,
or the varying surface builder copying an imported thickness aspect,
pass the parsed source store as the optional fourth argument so validation reads
source attributes and pending edits together. SDK methods provide it automatically.

### Hosted door topology

Use `analyzeDoorTopology` from `@ifc-lite/sdk` with IFC STEP bytes to get
model-local space IDs and door evidence. Each door carries its opening and
host IDs, inferred spaces, and any authored `IfcRelSpaceBoundary` record IDs.
`routing_eligible` marks the inferred pairs available to route queries.
A space body split into several meshes, for example by an indexed colour
map, is joined before its closure check.
A valid authored association outside the inferred pair makes the door
ineligible, including an association to an `IfcExternalSpatialElement`.
The opening is fitted as the minimum-area plan rectangle of its body.
An opening with only a `Reference` shape is fitted from that shape. The
analysis uses the hole already present in the host body. It reports
`blocked_aperture` when a recess or obstruction leaves less than half
the fitted width clear across the three measured heights. Room contact
is sampled just beyond the host faces. A separate wall or curtain-wall
panel touching the path from the opening to the room stops the probe.
A wall with `PredefinedType = USERDEFINED` and `ObjectType` set to
`Finish`, `Lining`, or `Cladding` is treated as an applied finish. For
IFC2X3 walls, the occurrence uses `ObjectType`. A conflicting wall type,
such as `PARTITIONING`, makes the wall a partition. Applied finishes let
door and shared-wall probes reach the room. Ramp and stair probes still
stop at finish walls. Coverings and independent plates such as wall
sheathing do not stop probes. Obstacle triangles that
cannot be read are left out. Shared-wall probes stop the same way, from the wall's
centre plane, and stair and ramp landing probes from the run end. When host
faces are missing, insufficient clearance still gives `blocked_aperture`.
Otherwise missing host faces give `unavailable_host_geometry`. Both statuses
exclude routing.

`findDoorTopologyRoute(bytes, from, to)` returns the shortest sequence by
door count in the known graph. The result carries spaces in visit order and
one door ID for each transition. `no_known_route` reflects the available evidence and may
include gaps in the model. Both `found` and `no_known_route` report
`work_limit_reached` when the work budget stopped analysis of any door.
A shorter route may exist when the flag is true. This API handles
hosted doors and closed space bodies within one STEP model. Run analyses of
large files in a worker when calling from a browser UI.

`analyzeSpatialTopology` also reports room occupancy samples, shared walls, and
stair and ramp endpoints. Occupancy counts triangle-centroid samples in a unique
closed space and can report multiple rooms for one element. Use the counts as
surface evidence. Shared walls require closed wall geometry and room probes on
opposite faces. Rooms are paired at stations at most 0.5 m apart along the
wall (24 at most, so wider on walls over 12 m), and one wall can report
several pairs. A station-based pair needs at least two stations. A wall
filling less than half its fitted box skips station sampling. A three-lane
majority probe can also find a pair with a narrow overlap between stations.
Stair and ramp evidence covers straight bodies of any plan proportion with a continuous
rising section that starts near the bottom of the body and ends near its top.
The section can include several ordinary risers within one sample bin.
The analysis checks individual rises when a bin spans a tall change. Abrupt
jumps or a section that
only follows the upper flight of a switchback leave the endpoints unresolved,
as does a run longer than 153.6 m.
Each candidate axis's section uses one unit of the work budget per triangle.
A stair or ramp within half a metre of a space without a closed body has no
endpoints, because a landing could belong to that space. A space with no
geometry at all has no known location, so it withholds every stair and ramp.
An unresolved endpoint is returned as `null`.

`findSpatialTopologyRoute(bytes, from, to)` returns a minimum-connector route
over eligible doors and two-sided stair or ramp connections. A shared wall
provides adjacency evidence and does not add a traversal edge. The
`work_limit_reached` flag identifies partial spatial analysis, including a door
that stopped at the work limit. Both `found` and `no_known_route` results carry
the same flag; when it is true, a shorter route may exist.

## Ground Investigation Data (AGS 4 to IFC4X3)

Convert AGS 4 ground investigation files into IFC4X3 models with `IfcBorehole`
and `IfcGeotechnicalStratum` geometry, property sets (location, geology,
samples, in-situ and lab tests, water levels), base quantities, materials,
`IfcProjectedCRS` + `IfcMapConversion` georeferencing, and spatial/aggregation
links. Every group in the AGS 4 file that the converter does not map is returned
in `unusedGroups`.

```ts
import { ags4ToIfc } from '@ifc-lite/sdk';

const agsText = [
  '"GROUP","LOCA"',
  '"HEADING","LOCA_ID","LOCA_NATE","LOCA_NATN","LOCA_GREF","LOCA_GL","LOCA_FDEP"',
  '"UNIT","","m","m","","m","m"',
  '"TYPE","ID","2DP","2DP","X","2DP","2DP"',
  '"DATA","BH01","530120.50","180450.25","EPSG:27700","14.20","12.00"',
].join('\n');

const result = ags4ToIfc(agsText, {
  sourceFileName: 'site-gi.ags',
  defaultDiameterMeters: 0.15,
});

// result.content is an IFC4X3_ADD2 STEP string
console.log(result.coverage.boreholes, result.coverage.strata, result.unusedGroups);
```

In the direct `@ifc-lite/sdk` (Node, headless scripts, or bundled TypeScript — not the viewer's sandboxed script console), the same IFC4X3 conversion is available on `bim.create.fromAgs4(input, options)`, and raw AGS 4 parsing into an `Ags4Document` is available on `bim.create.parseAgs4(input, options)`. Invalid syntax, unsupported length units, inverted depth intervals, conflicting CRS declarations, and inputs exceeding `DEFAULT_AGS4_LIMITS` throw a named `Ags4Error` with a `.code`.
