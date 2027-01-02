# @ifc-lite/cli

BIM toolkit for the terminal. The `ifc-lite` command reads, queries, validates, exports, creates, merges, converts, and diffs IFC files, and can script them with the `bim.*` SDK. Output is pipe-friendly and most commands support `--json` for machine-readable results, which makes it a good fit for both humans and LLM terminals.

## Install

Upgrade to Node.js 22 or later before installing this version. If you still use Node.js 20, stay on the previous `@ifc-lite/cli@0.53.x` series.

```bash
npm install -g @ifc-lite/cli
```

## Usage

```bash
ifc-lite info model.ifc
ifc-lite query model.ifc --type IfcWall --json
ifc-lite query model.ifc --type IfcWall --limit 1 --props --json
ifc-lite export model.ifc --format csv --type IfcWall --columns Name,Type,GlobalId
ifc-lite create wall --height 3 --thickness 0.2 --start 0,0,0 --end 5,0,0 --out wall.ifc
ifc-lite eval model.ifc "bim.query().byType('IfcWall').count()"
ifc-lite eval tests/models/cost/buildingsmart-cost-composition.ifc "bim.cost.evaluateItem({modelId:bim.model.activeId(),expressId:42})" --json
ifc-lite view model.ifc
```

`--out` replaces an existing file. Choose a new path.

The cost command above uses the canonical fixture at the shown path (fetch it
with `pnpm fixtures`); express ID 42 is its `External wall total` cost item.

`bim.cost` reads the loaded IFC source and returns decimal strings. Pending
edits in the session's mutation overlay are applied by default; pass
`{ includeMutations: false }` to read the values as the file on disk states them.

## Count doors by fire rating

Start with a local file named `model.ifc`. Count the doors and check which
properties the file supplies before choosing a column for the schedule.

```bash
ifc-lite query model.ifc --type IfcDoor --count --json
ifc-lite query model.ifc --type IfcDoor --property-names
```

The first command prints a JSON object with a `count` field. If it is zero,
check the input file and entity type. The second samples up to 50 doors,
so a property missing from the list can still occur on later doors.

```bash
ifc-lite schedule model.ifc --type IfcDoor \
  --columns "Name,GlobalId,Rating=Pset_DoorCommon.FireRating" \
  --group-by Rating --sort Name --subtotals count --format csv
```

The CSV lists doors by rating, sorted by name within each group. Look in
the `Rating` column for a line such as `Subtotal (Rating=EI30): 2` after
two doors rated EI30. The final `Total` appears in the first column and
should match the first command's count, including doors with a blank rating.

If the ratings are blank, check the set and property names in your file and
replace the path after `Rating=`. If the CLI reports an unknown header, use
the label on the left (`Rating`) for `--group-by`. You can save the CSV by
appending `> doors.csv` to the command.

## Opening models from OCI registries

Commands such as `info`, `diff` and `query` accept an `oci://` reference to a model
artifact in an OCI registry (GHCR, ECR Public, Harbor, `distribution`, ...):

```bash
ifc-lite info oci://ghcr.io/acme/tower-model:rev-b
ifc-lite diff --json oci://ghcr.io/acme/tower-model:rev-a oci://ghcr.io/acme/tower-model:rev-b
ifc-lite query oci://ghcr.io/acme/tower-model@sha256:<64 hex> --type IfcWall --count
```

- References are `oci://host[:port]/repository[:tag][@sha256:<hex>]`; the host
  is always named (there is no default registry).
- `localhost`, `127.0.0.1` and `[::1]` (any port) are reached over plain
  `http`; every other host over `https`.
- Credentials come from the environment only, never from Docker config or an
  implicit `GITHUB_TOKEN`: `IFC_LITE_OCI_USERNAME` with `IFC_LITE_OCI_PASSWORD`,
  or `IFC_LITE_OCI_TOKEN` (a registry bearer token). Set one form, not both.
  Without either the pull is anonymous.
- The model layer is capped at 1 GiB; `IFC_LITE_OCI_MAX_BYTES` (a positive
  integer number of bytes) changes the cap. The download is verified against
  its sha256 digest.
- Layer choice: a manifest with one layer uses it. Otherwise exactly one layer
  must have media type `application/x-step` or an
  `org.opencontainers.image.title` ending in `.ifc` / `.ifczip`; anything else
  fails with the list of layers. An index (multi-manifest) reference fails with
  its entries; pin one by digest. The artifact type is not checked.
- JSON output keeps its shape: the field that carries the file path
  (`info`'s `file`, `diff`'s `file1.path` / `file2.path`) carries the reference.

In GitHub Actions, pulling from GHCR with the workflow token:

```yaml
- run: ifc-lite info --json oci://ghcr.io/acme/tower-model:rev-b
  env:
    IFC_LITE_OCI_USERNAME: ${{ github.actor }}
    IFC_LITE_OCI_PASSWORD: ${{ secrets.GITHUB_TOKEN }}
```

### Publishing a model: `ifc-lite oci push`

```bash
ifc-lite oci push oci://ghcr.io/acme/tower-model:rev-c tower.ifc
# Pushed oci://ghcr.io/acme/tower-model:rev-c → sha256:… (layer sha256:…, 225635 bytes)
ifc-lite oci push oci://ghcr.io/acme/tower-model:rev-c tower.ifc --overwrite --json
ifc-lite oci push oci://localhost:5000/demo/model:v1 model.ifc \
  --annotation org.opencontainers.image.revision=abc123 \
  --annotation org.opencontainers.image.source=https://example.com/repo
```

- The artifact uses the layout the ifc-lite viewer publishes: `artifactType`
  `application/vnd.ifc-lite.ifc.v1`, the OCI empty config (`{}`), and exactly
  one layer of media type `application/x-step` whose
  `org.opencontainers.image.title` is the file name. Blobs are pushed first
  (config, then the layer), then the manifest under the tag.
- Manifest annotations: `org.opencontainers.image.created` (RFC 3339, UTC,
  whole seconds; taken from `SOURCE_DATE_EPOCH` when set, so pushing the same
  file twice gives the same manifest digest), `org.opencontainers.image.title`
  (the file name without its extension), and every `--annotation key=value`.
  The key must be non-empty and on one line; a later duplicate wins;
  `org.opencontainers.image.title` cannot be set this way (rename the file).
- The manifest and the layer carry `org.buildingsmart.ifc.profile`
  (`ifc-release/0`) and `org.buildingsmart.ifc.schema` (from `FILE_SCHEMA`).
  These keys are a provisional convention shared with subsoil, not a
  buildingSMART standard, and may change. They cannot be set with `--annotation`.
- The file is checked before any request with the same content check the
  loader uses (STEP envelope, terminator, DATA section), and its `FILE_SCHEMA`
  must name an IFC schema. `.ifczip` (by name or zip content) is refused:
  only plain IFC-SPF is supported for publishing for now.
- The reference must carry a tag; a digest reference is refused, since the
  digest is computed from the manifest. An existing tag is refused with
  `tag <tag> already exists; pass --overwrite to replace it` (exit 1) unless
  `--overwrite` is given. That check is a request before the write, so it is
  not atomic against another client pushing the same tag at the same moment.
- Credentials and the http/https rule are the same as for `oci://` input;
  push asks the registry for `pull,push` scope. Credentials are never printed.
- `--json` prints only
  `{ "reference", "digest", "layer": { "digest", "size", "mediaType" }, "artifactType" }`
  on stdout; errors go to stderr.

## Installation diagnostics

```bash
ifc-lite doctor
ifc-lite doctor --json > ifclite-diagnostics.json
```

Reports the CLI runtime, resolved versions of its declared first-party dependencies, and WASM binary structure, byte length and SHA-256. It loads no IFC model or geometry module, so it can report damaged package entries. Exit 0 means every reported check passed; exit 1 means a check failed. The report describes this CLI installation. WASM validation checks binary structure without initializing IFC bindings.

## Commands

- `doctor` - runtime, package versions and WASM binary checks

- `info` - model summary: schema, entities, storeys
- `structural` - read structural analysis models, members, connections, loads, reactions and physical links (`--json` for the full model)
- `query` - query entities by type, properties, quantities; supports `--sum`, `--group-by`, `--spatial`
- `props` - all properties for a single entity (`--id N`)
- `export` - export to `csv`, `json`, `ifc`, `obj`, `gltf`, `glb`, `jsonld`, `ifcx`, `usd`, `usdz`, `radiance`, `3dm`, `step`, `hbjson`, `dfjson`, `cityjson`, `cityjsonseq`, or `geoparquet`
- `ids` - validate a model against buildingSMART IDS rules; `ids audit|lint|fmt|diff|explain` check, format, compare and explain IDS files
- `validate` - structural validation checks; add `--express` for IFC EXPRESS schema validation via `@ifc-lite/validate`, or `--verified` for the Rattle engine, whose checking libraries are proved against our own specifications (Linux x86-64 with AVX2; its programs are a [separate download](https://github.com/LTplus-AG/ifc-rattle/releases/tag/v0.3.0), passed with `--rattle-bin <folder>`)
- `check` - run a `.rules.json` information-validation rule set (same engine as the viewer)
- `stats` - auto-calculated model KPIs and health check
- `lca` - life cycle assessment (GWP, UBP, primary energy) against KBOB data fetched from lcadata.ch and cached (`--dataset` for offline use, `--json`, `--csv`, `--mass-range`, `--assign`, `--min-score`, `--out`); automatic KBOB matches are marked `auto` with their score
- `clash` - geometric clash detection, `--matrix`, `--bcf` output
- `bcf` - create and inspect BCF collaboration files
- `create` - create IFC elements from scratch (walls, slabs, stairs, 29 types)
- `mutate` - modify properties or attributes and save
- `storey` - list, add, rename, edit, constrain, copy and delete storeys; geometry follows
- `georef` - show, set, update, remove, check and fix georeferencing
- `site-context` - Swiss terrain, parcel and neighbouring buildings around a georeferenced model as one GLB
- `derive-structural` - derive a linked structural analysis model from beams, columns, slabs and walls
- `merge` - merge multiple IFC files into one federated file
- `convert` - convert between IFC schema versions (`--schema IFC4`)
- `diff` - compare two IFC files; `--by-content` matches re-GUIDed elements, `--geometry` adds a mesh pass with `--split-merge`/`--successors` claims, `--lineage-out` writes lineage for `rekey`
- `rekey` - carry a table keyed on old element keys across a revision
- `eval` / `run` - run SDK expressions or scripts against a model
- `ask` - natural language BIM queries
- `view` - interactive 3D viewer in the browser, controllable via REST (`/api/command`)
- `analyze` - query plus colorize/isolate/heatmap results in the running viewer
- `simplify` - demesher: simplify meshes, write a lighter IFC
- `mcp` - start an MCP server; over stdio it preloads the given IFC files, over `--transport http` each session starts empty and loads models with `model_load`; `mcp install --client <claude-code|claude-desktop|cursor|vscode>` adds it to a client's config
- `layer` - layered change tracking over a local store (`.ifc-lite/`)
- `ref` - manage named refs in the layer store
- `oci push` - publish an IFC file to an OCI registry (see above)
- `anonymize` - export selected objects + context as an anonymized IFC
- `schedule` - tabular element schedule of one class (csv/json/md/html), or `schedule tasks <file.ifc>` for an IFC 4D task schedule report (start/finish dates, dependencies, calendars)
- `delivery` - repeatable delivery check (structural + IDS + rule sets) from a saved recipe
- `semantic` - shared semantic profiles, SHACL validation, JSON/SPARQL queries and an HTTPS relay (`ifc-lite semantic <validate|query|assets|serve>`; see `ifc-lite --help`)
- `flow` - run, resume, review, describe and validate Flow node graphs headlessly; `flow bcf` inspects and reconciles durable BCF writes (see below)
- `gym` - reset/step/reward environment loop over the existing schema/clash/ids checks (see below)
- `schema`, `bsdd`, `diagnose-geometry`, `extract-entities`, `generate-spaces`, `lod`, `ext` - see `ifc-lite --help`

Global flags: `--json`, `--verbose`, `--quiet`, `--debug`, `--log-level <level>`.

### Semantic datasets

Semantic datasets use the same shared profile and provider engine as the viewer. Run `ifc-lite semantic --help` for `validate`, `query`, `assets`, and authenticated HTTPS `serve`; see the [headless semantic guide](https://ifclite.dev/docs/guide/semantic-headless/).

### Structural analysis

`ifc-lite structural model.ifc` reports structural collection counts. Add
`--json` for analysis models, members, connections, loads with applied values,
load groups/cases, reactions, result groups and physical links. This is read-only.
See the [structural guide](https://ifclite.dev/docs/guide/structural-analysis/).

## gym

`ifc-lite gym` is a prototype reset/step/reward environment API over the existing headless checks: the skeleton of an RLVR environment for buildings (see the [World Gym README](https://github.com/LTplus-AG/ifc-lite/blob/main/tools/world-gym/README.md) and [section 6 of the benchmark specification](https://github.com/LTplus-AG/ifc-lite/blob/main/tools/world-gym/benchmark/BENCHMARK.md#6-episode-access-for-rl-style-consumers)). It wraps a model - either a fixed file (`--model`) or a procedurally generated World Gym episode (`--seed`) - and lets an agent apply data-mutation ops, scoring each step against the same schema/clash/ids checks the `validate`, `clash`, and `ids` commands already run.

```bash
ifc-lite gym --model model.ifc --checks schema,clash
ifc-lite gym --model model.ifc --checks schema,clash,ids --ids rules.ids
ifc-lite gym --seed 42 --checks schema,clash          # generated episode (repo checkout only)
ifc-lite gym --seed 8 --family frame --corrupt --checks schema
```

The protocol is newline-delimited JSON: one JSON object per line, in both directions.

- On start, `gym` prints one line: `{"type":"reset","observation":{...},"channels":{...}}`. `observation` has sorted `entityCounts` (by IFC type), `storeyCount`, and `schema` version. `bounds` is always `null` in v0 (a known gap: no geometry pass runs on `reset`, see below). Generated episodes add an `episode` field: `{seed, family, corrupted}`.
- Send `{"type":"step","ops":[...]}` on stdin to apply ops and score the result. `gym` replies `{"type":"reward","channels":{...},"done":false}`. A step batch is atomic: it either fully applies or (on any malformed op or scoring failure) leaves the session unchanged and replies with an error line.
- Send `{"type":"reset"}` to reload the pristine model; replies like the initial reset.
- Send `{"type":"reset","seed":8}` (optional `family`, `corrupt` OR `corruptRate`) to swap to a fresh generated episode mid-session.
- Send `{"type":"close"}` to exit 0.
- Malformed JSON or an unknown command/op never crashes the process: it replies `{"type":"error","message":"..."}` and keeps reading.

Episode factory: `--seed <n>` generates a deterministic World Gym benchmark model in-process instead of loading a file. `--family frame|office|auto` pins the family; corruption follows the benchmark's deterministic draw at the spec's corrupt rate unless `--corrupt`/`--no-corrupt` forces it or `--corrupt-rate <p>` overrides the rate (forcing and a rate are mutually exclusive). The generator is dynamically imported from a repo checkout (`tools/world-gym/`); the published npm package prints a clear error for `--seed` while `--model` keeps working.

Reward shaping: numeric channel scores range from 0 to 1, with higher scores preferred. The IDS channel reports `score: null` and an `error` when `--ids` is missing. The clash channel reports `score: null` and an `error` when source bytes are unavailable. Otherwise its score is `1 / (1 + totalClashes)`, rounded to six decimal places. Use `totalClashes` to distinguish counts that round to the same score.

v0 ops mirror `bim.mutate`'s method names exactly: `setProperty`, `setAttribute`, `deleteProperty` (all keyed by `expressId`). Geometry-creating ops (new walls, slabs, etc.) are out of scope for v0.

```json
{"type":"step","ops":[{"op":"setProperty","expressId":42,"psetName":"Pset_WallCommon","propName":"IsExternal","value":true}]}
```

Determinism: the same model plus the same op sequence yields byte-identical reward lines (sorted arrays, no timestamps, fixed-precision floats).

## Durable Flow BCF writes

Flow BCF API creates persist a credential-free intent before sending in
`IFCLITE_BCF_OUTBOX_DIR` (default `~/.ifc-lite/bcf-outbox`). Preserve
this directory across restarts. Unknown outcomes block identical writes until review:

```bash
ifc-lite flow bcf list
ifc-lite flow bcf check <entryId> --allow-host bcf.example.com --token-env BCF_TOKEN
# Only if this read sees the full collection in the original write access scope:
ifc-lite flow bcf check <entryId> --allow-host bcf.example.com --token-env BCF_TOKEN --confirm-full-read-access
ifc-lite flow bcf reconcile <entryId> --guid <checkedGuid>
# Only after a complete empty check with explicitly confirmed full read visibility:
ifc-lite flow bcf confirm-absent <entryId>
```

Check reads the recorded target using a fresh explicit host grant and an environment
variable reference for the token. Review the actual server object before reconciling a
checked candidate. Reconciliation records its GUID durably and never sends a write.
Only an explicitly full-visibility complete empty check permits `confirm-absent`, which releases the
intent for a later deliberate rerun and sends nothing itself. Unavailable or ambiguous
checks do not permit release. Token presence is not proof of visibility: `--confirm-full-read-access` asserts that this authorized read sees the full target collection under the same access scope as the original write. Omit `--token-env` for a genuinely public server; the visibility assertion remains required for absence. The journal retains this proof marker, without storing credential or principal identity. Older markerless absent checks stay readable but require a fresh asserted check before release. Storage errors and secret-bearing payloads refuse the effect.

## Links

- Docs: https://ifclite.dev/docs/
- Source: https://github.com/LTplus-AG/ifc-lite

## License

MPL-2.0
