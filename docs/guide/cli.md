# CLI Toolkit

The `@ifc-lite/cli` package provides a complete BIM toolkit for the terminal. Query, validate, export, create, merge, convert, diff, and script IFC files — no browser or viewer required.

Designed for both **humans** and **LLM terminals** (Claude Code, Cursor, Windsurf, etc.).

## Installation

Upgrade to Node.js 22 or later before installing this version. If you still use Node.js 20, stay on the previous `@ifc-lite/cli@0.53.x` series.

```bash
npm install -g @ifc-lite/cli
```

Or run directly with npx:

```bash
npx @ifc-lite/cli info model.ifc
```

## Choosing output files

Give each report, model and sidecar its own path. Writing with `--out` (in `export`, `convert`, and `merge`), `--bcf` or `--csv` (in `clash`), or `--retained-report` replaces any existing non-input file at that path, so choose a new name. A model pulled from an `oci://` reference has no local input path. The CLI still checks local files and sidecars against each other. The CLI refuses an output that would overwrite an input, including through a symlink or hard link. This includes implicit outputs such as LOD1 metadata and the orphan rows from `rekey`. Choose a separate destination even when editing a model with `mutate`, `storey`, `georef` or `flow run`. Saving writes a new model and can change the original encoding or discard data from an IFCZIP archive.

On volumes that generate DOS short names, avoid output names such as `LONGFI~1.IFC` alongside long filenames with matching DOS extensions. The CLI refuses ambiguous pairs because the short name assigned at creation depends on other directory entries.

When converting valid IFCX to IFC5 with the same input and output file, `convert` validates the model and leaves its bytes untouched. Other conversions require a separate output.

Some workflows deliberately update a file in place. `schedule --save` can replace the loaded `--spec`, but must leave the IFC model intact. `ext sign --force` can replace the input bundle. `ext pack` always requires a separate output archive, including with `--force`. Neither `ext pack` nor `ext sign` can overwrite the signing key or a file loaded from the bundle directory. `bcf add-comment` can save back to the same BCF file. With `diff --by-content`, an identity map or lineage file can be read and updated using the corresponding input and output flags. Keep identity and lineage in separate files.

## Quick Start

```bash
# Inspect a model
ifc-lite info model.ifc

# Query walls
ifc-lite query model.ifc --type IfcWall

# Export to CSV
ifc-lite export model.ifc --format csv --type IfcWall --out walls.csv

# Validate against IDS rules
ifc-lite ids model.ifc requirements.ids

# Create an IFC file from scratch
ifc-lite create wall --height 3 --thickness 0.2 --out wall.ifc

# Merge multiple files
ifc-lite merge arch.ifc struct.ifc mep.ifc --out federated.ifc

# Convert schema version
ifc-lite convert model.ifc --schema IFC4 --out model-ifc4.ifc

# Compare two files
ifc-lite diff model-v1.ifc model-v2.ifc

# Validate structure
ifc-lite validate model.ifc

# Detect geometric clashes
ifc-lite clash model.ifc --matrix

# Model KPIs and health check
ifc-lite stats model.ifc

# Ask questions in natural language
ifc-lite ask model.ifc "how many walls?"

# Pull suspect entities into a small standalone IFC
ifc-lite extract-entities model.ifc --product 2O2Fr\$t4X7Zf8NOew3FLKr --out subset.ifc

# Evaluate SDK expressions
ifc-lite eval model.ifc "bim.query().byType('IfcWall').count()"

# Generate lightweight preview artifacts
ifc-lite lod model.ifc --level 0 --out model.lod0.json
ifc-lite lod model.ifc --level 1 --out model.glb --meta model.lod1.json
```

### Choosing a validation command

| What you are checking | Command |
|---|---|
| IFC file structure and (with `--express`) EXPRESS schema rules | `ifc-lite validate model.ifc` (add `--express` for EXPRESS checks) |
| Model against a buildingSMART IDS XML file | `ifc-lite ids model.ifc rules.ids` |
| Model against your own `.rules.json` rule set | `ifc-lite check model.ifc --rules file.rules.json` |
| An IDS file itself while writing it | `ifc-lite ids lint rules.ids` (46 rules available, 44 enabled by default; `IDSL-ENT-003` and `IDSL-SPEC-008` are opt-in) and `ifc-lite ids audit rules.ids` (IDS 1.0 conformance) |

For tabular output, use `ifc-lite schedule` for human-readable schedules and `ifc-lite export --format csv` for raw data. To convert STEP to IFC5, use `ifc-lite convert model.ifc --schema IFC5 --out model.ifcx`.

### Global Flags

Available on every command:

| Flag | Description |
|------|-------------|
| `--help`, `-h` | Show help |
| `--version`, `-v` | Show version |
| `--json` | Machine-readable output |
| `--verbose` | Show parser and geometry diagnostics on stderr |
| `--quiet` | Errors only |
| `--debug` | Verbose plus stack traces on error |
| `--log-level <level>` | `error`, `warn`, `info`, or `debug` (explicit level wins over the shorthands) |

`--out` is per command (see each command's usage line). Wherever a command
takes it, a missing path, a path that is really the next flag (`--out --type
IfcWall`) and a second `--out` are refused with exit 1 before anything is
written.

`--out=walls.csv` is the same as `--out walls.csv`.

### Models in OCI registries

Commands that read an IFC model (all but `view` and the IFCX `layer`/`ref`
store) accept `oci://host[:port]/repository[:tag][@sha256:<hex>]` in place of a
path, and pull the model layer from the registry:

```bash
IFC_LITE_OCI_TOKEN=... ifc-lite info --json oci://ghcr.io/acme/tower-model:rev-b
```

Loopback hosts (`localhost`, `127.0.0.1`, `[::1]`) use plain `http`, all others
`https`. Credentials come only from `IFC_LITE_OCI_USERNAME` +
`IFC_LITE_OCI_PASSWORD` or `IFC_LITE_OCI_TOKEN`; the layer is capped at 1 GiB
(`IFC_LITE_OCI_MAX_BYTES`). A multi-layer artifact must have exactly one layer
typed `application/x-step` or titled `*.ifc` / `*.ifczip`. The
[CLI README](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/cli#opening-models-from-oci-registries)
has the full rules and a GitHub Actions example.

`ifc-lite oci push` publishes a model:

```bash
IFC_LITE_OCI_TOKEN=... ifc-lite oci push oci://ghcr.io/acme/tower-model:rev-c tower.ifc
# Pushed oci://ghcr.io/acme/tower-model:rev-c → sha256:… (layer sha256:…, 225635 bytes)
ifc-lite oci push oci://ghcr.io/acme/tower-model:rev-c tower.ifc --overwrite --json \
  --annotation org.opencontainers.image.revision=abc123
```

The artifact has type `application/vnd.ifc-lite.ifc.v1`, the OCI empty config,
and one `application/x-step` layer titled with the file name; the manifest
carries `org.opencontainers.image.created` (from `SOURCE_DATE_EPOCH` when set,
so equal files give equal digests), `org.opencontainers.image.title` (the file
name without extension), and the provisional `org.buildingsmart.ifc.profile` and
`org.buildingsmart.ifc.schema` keys (a convention shared with subsoil, not a
buildingSMART standard). The file must pass the loader's IFC check before
any request is made, and `.ifczip` is not supported yet. The reference needs a
tag; an existing tag is refused unless `--overwrite` is given (exit 1). Same
credentials and http/https rule as above. `--json` prints
`{ reference, digest, layer: { digest, size, mediaType }, artifactType }`.

## Installation diagnostics

```bash
ifc-lite doctor
ifc-lite doctor --json > ifclite-diagnostics.json
```

Use this report when the CLI cannot find a package or its WASM artifact. It inspects this CLI installation's declared first-party dependencies using package resolution, including ESM-only entry points, without executing those modules. Commands load on demand so a damaged IFC dependency can still be diagnosed.

The JSON protocol has `reportVersion: 1`, `target: "cli-installation"`, runtime details, package versions/statuses, and a `wasm` check with binary length and SHA-256 when readable. `ok` is true only when all reported checks pass. Exit status is 0 on success and 1 on a failed check. WASM validation checks binary structure; it performs no IFC binding initialization or geometry processing. See [installation error codes](error-handling.md#installation-diagnostics).

## Commands

### `view` — 3D Viewer

Launch an interactive WebGL 2 viewer in the browser. Control it from the terminal, scripts, or AI assistants via REST API.

```bash
ifc-lite view model.ifc                          # Open in browser
ifc-lite view model.ifc --port 3456 --no-open    # Fixed port, no auto-open
ifc-lite view --empty --port 3456                 # Empty scene for live creation
```

Refresh the page to see edits saved in place. If your editor replaces the file when saving, stop the viewer and run `ifc-lite view` again to open the new file.

While running, type interactive commands (`colorize IfcWall red`, `isolate IfcSlab`, `view top`, `reset`) or send commands from another terminal:

```bash
ifc-lite view --port 3456 --send '{"action":"colorize","type":"IfcWall","color":[1,0,0,1]}'
```

The viewer exposes a REST API for external tool integration (`/api/command`, `/api/create`, `/api/export`, `/api/status`). See the full [3D Viewer & Analysis](viewer-api.md) guide for details.

**Flags:**

| Flag | Description |
|------|-------------|
| `--port <N>` | Listen on a specific port (default: random) |
| `--no-open` | Don't auto-open the browser |
| `--empty` | Start with an empty scene |
| `--send <json>` | Send a command to an already-running viewer |

---

### `analyze` — Visual Analysis

Query entities and push color overlays to a running viewer. Requires a viewer to be running first.

```bash
# Start viewer, then analyze
ifc-lite view model.ifc --port 3456 --no-open &

ifc-lite analyze model.ifc --viewer 3456 --type IfcWall --color red
ifc-lite analyze model.ifc --viewer 3456 --type IfcWall --missing "Pset_WallCommon.FireRating" --color red
ifc-lite analyze model.ifc --viewer 3456 --type IfcSlab --heatmap "Qto_SlabBaseQuantities.GrossArea"
ifc-lite analyze model.ifc --viewer 3456 --type IfcDoor --isolate --color green --flyto
ifc-lite analyze model.ifc --viewer 3456 --rules rules.json --json
```

Supports property filters (`--where`), missing-property checks (`--missing`), heatmaps (`--heatmap`), and batch rules from a JSON file (`--rules`). See the full [3D Viewer & Analysis](viewer-api.md#analyze-visual-analysis-overlay) guide.

**Flags:**

| Flag | Description |
|------|-------------|
| `--viewer <port>` | Port of running viewer (**required**) |
| `--type <T>` | IFC type to analyze |
| `--missing <Pset.Prop>` | Find entities missing a property |
| `--where <expr>` | Property filter (e.g. `GrossArea>100`) |
| `--color <name>` | Color matched entities |
| `--heatmap <Pset.Prop>` | Gradient color by numeric value |
| `--palette <name>` | Heatmap palette: `blue-red`, `green-red`, `rainbow` |
| `--isolate` | Hide non-matching entities |
| `--flyto` | Fly camera to results |
| `--name <label>` | Label for the single rule built from the flags (default: type plus check) |
| `--rules <file>` | Batch rules from JSON |
| `--json` | Machine-readable output |
| `--out <file>` | Write match results as JSON to a file instead of stdout |

---

### `structural` - Read structural analysis

Read structural analysis data without modifying the file:

```bash
ifc-lite structural model.ifc
ifc-lite structural model.ifc --json > structural.json
```

The table counts analysis models, members, connections, loads, load groups and
cases, reactions, result groups and physical links. JSON includes their read-model
records, actions' resolved `appliedLoad` values, and a `links` array pairing
model-local `structuralItemId` and `physicalElementId`. Missing parser values
are omitted. `loadsTruncated` flags a bounded applied-load walk. See
[Structural analysis](structural-analysis.md) for coverage and limits.

### `info` — Model Summary

Print schema version, entity counts, storeys, and top entity types.

```bash
ifc-lite info model.ifc
ifc-lite info model.ifc --json
```

=== "Table Output"

    ```
      File:     model.ifc
      Schema:   IFC4
      Size:     12.3 MB
      Entities: 45,821
      Parsed:   340ms

      Storeys:
        - Ground Floor
        - First Floor
        - Second Floor

      Entity types (top 10):
         Type              │ Count
        ───────────────────┼───────
         IfcWall           │ 234
         IfcDoor           │ 87
         IfcWindow         │ 156
         ...
    ```

=== "JSON Output (--json)"

    ```json
    {
      "file": "model.ifc",
      "schema": "IFC4",
      "fileSize": 12902400,
      "entityCount": 45821,
      "parseTime": "340ms",
      "storeys": ["Ground Floor", "First Floor", "Second Floor"],
      "typeCounts": {
        "IfcWall": 234,
        "IfcDoor": 87,
        "IfcWindow": 156
      }
    }
    ```

---

### `stats` - Model KPIs

Auto-calculated building metrics and a model health check in one command.
Areas are in m2 and volumes in m3, in the text and in `--json` alike, whatever
units the file is written in: a quantity with its own `Unit` is converted by
that unit, any other by its owning project's area, volume or length unit. When
a total converts non-SI quantities, the text output states the source unit(s)
and `--json` records them in `quantities.sourceUnits` (and `materials[].sourceUnits`).
Distinct quantity members read by the totals whose own `Unit` cannot be read
have no known scale, so they are left out of the totals rather than summed as if
they were SI, and the Validation block counts them (`validation.unresolvedQuantityUnits`
in `--json`).

```bash
ifc-lite stats model.ifc
ifc-lite stats model.ifc --json
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--json` | Full report as JSON |

---

### `lca` - Life Cycle Assessment

Calculate per-material and model-wide embodied impacts (GWP, UBP 2021, and primary energy) against KBOB data from [lcadata.ch](https://www.lcadata.ch) (`@ifc-lite/lca` ships no KBOB data). Physical elements (`IfcElement`, excluding `IfcFeatureElement` and `IfcVirtualElement`) are split into material shares via `extractMaterialVolumes` and `sharesFromVolumes`, matched lexically with `matchMaterials`, and summed with `calculate`.

The assessment counts matching material assignments once. A single material may also name a layer in a more detailed breakdown. If assignments disagree about the materials or their volumes, the assessment lists the element once as `unresolved` and marks the total as partial.

When proportions are missing, lists and profiles split equally, as do constituents without fractions or usable widths. The CLI and viewer flag the assumption without marking the total partial. The number of calculated shares using this assumption appears in JSON as `summary.assumedEqualShares` and in the CSV total row as `AssumedEqualShares`. A single remaining constituent receives the exact remainder. A list repeating one material creates no uncertainty. Neither case counts as an assumed split.

Any share that cannot be quantified, matched, or unit-converted is omitted from the totals rather than counted as zero, and all uncalculated shares are listed by reason (`unresolved`, `incomplete`, `no-quantity`, `unassigned`, `unknown-code`, `unit-mismatch`, `mass-range`, `invalid-quantity`, `overflow`) so partial totals are clearly marked.

The first run fetches KBOB 2009/1:2022 v9.0 (edition key `2009-1-2022-v9.0`) from lcadata.ch and caches it in `$XDG_CACHE_HOME/ifc-lite/lca` (default `~/.cache/ifc-lite/lca`). Later runs use the cached copy and work offline; `--refresh` fetches it again, and `--edition` picks another edition (`8.02`, `9.0` for any v9.0 edition, or `current` for whatever KBOB publishes last), cached separately. Without network access or a cached copy the command exits with an error; pass `--dataset <file>` (a `lcadata/dataset@1` document) to work fully offline. `IFC_LITE_LCADATA_URL` points the fetch at another host, such as a mirror or proxy.

Automatic matches are lexical guesses that nobody has reviewed, and some are wrong. Each material shows where its KBOB code came from: `auto` with the match score, or `assigned` when you set it with `--assign`. When the totals rest on any automatic match, the table says so, the CSV `Total` row carries `auto:N` in `MatchSource`, and the JSON `summary.autoMatchedMaterials` counts them. Check each `auto` code and correct wrong ones with `--assign`. The CSV ends with a `dataset` row naming the KBOB edition and its attribution.

```bash
ifc-lite lca model.ifc
ifc-lite lca model.ifc --json
ifc-lite lca model.ifc --csv --out lca.csv
ifc-lite lca model.ifc --format csv --separator ';'
ifc-lite lca model.ifc --mass-range mean --json
ifc-lite lca model.ifc --assign "Mauerwerk=02.002" --min-score 0.7
ifc-lite lca model.ifc --edition current --refresh
ifc-lite lca model.ifc --dataset kbob-9.0.json
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--json` | Output full LCA report as JSON (`--format json`) |
| `--csv` | Output RFC-4180 CSV breakdown, total, and uncalculated rows (`--format csv`) |
| `--format <mode>` | Output format: `table` (default), `json`, or `csv` |
| `--mass-range <mode>` | Density choice (`min`, `mean`, `max`) for KBOB entries published with a density range |
| `--assign <material>=<code>` | Use this KBOB code for the material instead of the automatic match (repeatable). A code a spreadsheet stripped of its leading zero (`2.002`) resolves to `02.002` when only one code has that value. Refused if the code is not in the loaded dataset or the material is not in the model |
| `--min-score <n>` | Leave automatic matches scoring below `n` (0 to 1, default 0.5) unassigned, so they count as not calculated |
| `--dataset <file>` | Read the KBOB dataset from this `lcadata/dataset@1` file instead of lcadata.ch |
| `--edition <e>` | KBOB edition to fetch: a full key such as `2009-1-2022-v9.0` (default), a label such as `9.0` or `8.02` (any edition with that version), or `current` |
| `--refresh` | Fetch the edition again even when it is cached |
| `--separator <char>` | CSV delimiter (default `,`; supports `\t` for TSV) |
| `--out <file>` | Write output to a file instead of stdout |

---

### `query` — Query Entities

Filter entities by type, properties, or spatial structure. Optionally include properties, quantities, materials, classifications, attributes, relationships, type properties, and documents.

```bash
# By type
ifc-lite query model.ifc --type IfcWall
ifc-lite query model.ifc --type IfcWall,IfcDoor

# With property filter
ifc-lite query model.ifc --type IfcWall --where "Pset_WallCommon.IsExternal=true"

# With properties and quantities included
ifc-lite query model.ifc --type IfcWall --props --quantities --json

# With materials, classifications, and relationships
ifc-lite query model.ifc --type IfcWall --materials --classifications --relationships --json

# All data at once
ifc-lite query model.ifc --type IfcWall --all --json

# Count only
ifc-lite query model.ifc --type IfcDoor --count

# Aggregate quantities
ifc-lite query model.ifc --type IfcWall --sum GrossSideArea
ifc-lite query model.ifc --type IfcWall --group-by material --json

# Discover which quantity/property names exist on a type
ifc-lite query model.ifc --type IfcWall --quantity-names
ifc-lite query model.ifc --type IfcWall --property-names

# Spatial tree
ifc-lite query model.ifc --spatial
ifc-lite query model.ifc --spatial --summary

# Pagination
ifc-lite query model.ifc --type IfcWall --limit 10 --offset 20
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--type <T>` | Filter by IFC type (comma-separated) |
| `--where <filter>` | Property filter: `PsetName.PropName=Value`; a value defined on the element's type counts, the element's own value winning |
| `--select <selector>` | IfcOpenShell-style selector (classes union with `--type`; properties AND with `--where`) |
| `--storey <name>` | Filter to elements in a storey |
| `--props` | Include property sets in output |
| `--quantities` | Include quantity sets in output |
| `--materials` | Include material assignments |
| `--classifications` | Include classification references |
| `--attributes` | Include IFC schema attributes |
| `--relationships` | Include relationship data |
| `--type-props` | Include type-level properties |
| `--documents` | Include linked documents |
| `--all` | Include all data (properties, quantities, materials, etc.) |
| `--count` | Return count instead of entities |
| `--sum` / `--avg` / `--min` / `--max <Qty>` | Aggregate a quantity across matches |
| `--group-by <key>` | Group results (`type`, `storey`, `material`, or `PsetName.PropName`; duplicate or unnamed storeys keep separate `#id` labels) |
| `--unique <prop>` | List distinct values of a property |
| `--quantity-names` | List quantity names present on a type (requires `--type`) |
| `--property-names` | List property names present on a type (requires `--type`) |
| `--sort <key>` / `--desc` | Sort results |
| `--spatial` | Show spatial tree (storeys and elements) |
| `--summary` | Condensed spatial tree (with `--spatial`) |
| `--limit <N>` | Limit result count |
| `--offset <N>` | Skip first N results |
| `--json` | JSON output |

`--select` accepts selector text directly — a lossless subset of the IfcOpenShell
grammar; unsupported constructs throw. `--type` and `--where` remain the CLI's own
filter surface for everything else. See [Selector Syntax](selector-syntax.md) for
how each selector construct is spelled across surfaces.

---

### `props` — Entity Properties

Show all properties, quantities, materials, classifications, and relationships for a single entity.

```bash
ifc-lite props model.ifc --id 42
```

Returns a complete JSON object with:

- `attributes` — IFC schema attributes (Name, Description, ObjectType, etc.)
- `properties` — All IfcPropertySet data, with the values the entity's type supplies (the entity's own value wins)
- `quantities` — All IfcElementQuantity data, merged with the type's the same way
- `classifications` — Classification references
- `materials` — Material assignments (layers, profiles, constituents)
- `typeProperties` — Property and quantity sets of the entity's type object, as defined on the type
- `relationships` — Voids, fills, groups, connections

---

### `export` — Export Data

Export entity data to CSV, JSON, IFC STEP, and other formats.

```bash
# CSV export
ifc-lite export model.ifc --format csv --type IfcWall --columns Name,Type,GlobalId

# JSON export
ifc-lite export model.ifc --format json --type IfcWall,IfcDoor

# With property columns (dot notation)
ifc-lite export model.ifc --format csv --type IfcWall \
  --columns Name,Type,Pset_WallCommon.IsExternal,Pset_WallCommon.FireRating

# IFC STEP re-export with schema conversion
ifc-lite export model.ifc --format ifc --schema IFC4 --out filtered.ifc

# GLB whose element nodes are named by GlobalId (for tools that look objects up by node name)
ifc-lite export model.ifc --format glb --name-by-global-id --out model.glb

# Rhino (.3dm) — IFC layers, blocks, materials and user text
ifc-lite export model.ifc --format 3dm --out model.3dm

# OpenUSD (.usda) — a real Z-up USD stage (whole model; opens in usdview/Blender/Omniverse)
ifc-lite export model.ifc --format usd --out model.usda

# Phone-ready USDZ (.usdz) — uncompressed 64-byte-aligned Y-up package with textures
ifc-lite export model.ifc --format usdz --units centimeters --out model.usdz

# Radiance daylight simulation bundle (directory or .zip with .rad, sky.rad, .pts, .rif)
ifc-lite export model.ifc --format radiance --latitude 47.3769 --longitude 8.5417 --date 2026-06-21T12:00:00Z --out daylight.zip

# CityJSON 2.0 (.city.json) or CityJSONSeq (.city.jsonl) — buildings for city models / GIS,
# in the model's EPSG CRS when its IfcMapConversion resolves (whole model)
ifc-lite export model.ifc --format cityjson --out model.city.json

# GeoParquet 1.1: one row per entity with its plan footprint (WKB), in map coordinates
# when the model's IfcMapConversion resolves to an EPSG CRS (whole model, requires --out)
ifc-lite export model.ifc --format geoparquet --out footprints.parquet

# Limit results
ifc-lite export model.ifc --format csv --type IfcWall --limit 50

# Write to file
ifc-lite export model.ifc --format csv --out walls.csv
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--format <fmt>` | `csv`, `json`, `ifc`, `obj`, `gltf`, `glb`, `jsonld`, `step`, `ifcx`, `usd`, `usdz`, `radiance`, `3dm`, `hbjson`, `dfjson`, `cityjson`, `cityjsonseq`, or `geoparquet` |
| `--type <T>` | Filter entities by type |
| `--where <filter>` | Property filter: `PsetName.PropName=Value` |
| `--storey <name>` | Filter to elements in a storey |
| `--columns <cols>` | Comma-separated columns (supports `PsetName.PropName`) |
| `--separator <sep>` | CSV separator: one character (default: `,`); `\t` for tab |
| `--schema <ver>` | IFC schema for STEP export. Accepts `IFC2X3`, `IFC4`, `IFC4X1`, `IFC4X2`, `IFC4X3`, `IFC5` and recognized revisions such as `IFC4X3_ADD2`. For IFCX use `ifc-lite convert --schema IFC5`. |
| `--name <str>` | Model name for geometry exports |
| `--limit <N>` | Limit result count |
| `--diagnostics` | Print a geometry summary after mesh-based exports |
| `--profile` | `obj`/`gltf`/`glb`/`jsonld`/`ifcx`/`usd`/`step`: print WASM init and export wall time to stderr |
| `--scale <step>` | `cityjson`/`cityjsonseq`: vertex grid in output units (default `0.001`, millimetres) |
| `--blocks-only` | `cityjson`/`cityjsonseq`: buildings as LoD0/LoD1 only; rooms and elements keep their attributes but no geometry |
| `--name-by-global-id` | `gltf`/`glb`: make each element one node named by its `GlobalId`, with its mesh parts as children |
| `--units`, `--up-axis`, `--no-center`, `--no-textures` | `usdz`: output units (`centimeters`/`meters`), vertical axis (`Y`/`Z`), disable origin centering, or omit embedded textures |
| `--latitude`, `--longitude`, `--elevation`, `--date`, `--sky`, `--north`, `--ground-reflectance` | `radiance`: site coordinates, elevation (m), UTC/offset ISO-8601 timestamp, sky (`cie-clear`/`cie-overcast`/`uniform`), True North offset, and ground reflectance (default 0.2) |
| `--turbidity`, `--horizontal-illuminance` | `radiance`: Linke turbidity of `cie-clear` on the original Kasten scale (1.5 to 8.5, default 3; warns outside 2.01 to 5.56, a range derived from the aerosol limit of Molineaux et al. 1995); horizontal illuminance in lux, required for `uniform` |
| `--workplane-height`, `--grid-spacing`, `--wall-offset`, `--glazing-transmittance` | `radiance`: per-space `.pts` sensor grid geometry and default glazing visual transmittance |
| `--out <file>` | Write to file (or directory for `--format radiance`) instead of stdout |

The CityJSON mapping, LoD claims and georeferencing rules are in the
[exporting guide](exporting.md#cityjson-export); the GeoParquet columns and CRS
handling in [GeoParquet footprints](exporting.md#geoparquet-footprints-native-export).
The GeoParquet export prints the CRS (or a warning when the model is not
georeferenced) on stderr and writes it as PROJJSON in the file's
`geo.columns.Footprint.crs`, or `null` with a warning when it has no definition for it.

#### Rhino export options

For `--format 3dm`, `--out` is required. Entity filters (`--type`, `--storey`,
`--where`, `--limit`) restrict exported objects; a zero-match filter fails closed.

| Flag | Values / default |
|---|---|
| `--units` | `source` (default), `meters`, `millimeters`, `centimeters`, `feet`, `inches` |
| `--coordinates` | `local` (default), `world` |
| `--layers` | `spatial-class` (default), `class`, `presentation` |
| `--properties` | `all` (default), `attributes`, `none` |
| `--no-instancing` | Bake repeated geometry instead of blocks |
| `--no-spaces` | Exclude spaces (included on hidden layers by default) |
| `--no-normals` | Omit vertex normals |
| `--layer-slicing` | Enable material-layer slicing |
| `--3dm-version` | `7`, `8` (default) |

Scene warnings print to stderr.

---

### `schedule` — Tabular Schedules

Door and window presets (including `IfcDoorStandardCase` and `IfcWindowStandardCase`) include Mark (`Tag`), FireRating, IsExternal, Width and Height. CLI schedules and SDK CSV/JSON exports use base quantities when present and otherwise read `OverallWidth` and `OverallHeight` in the model’s length unit.

Generate an AEC-style schedule (door schedule, window schedule, room schedule, material takeoff, …) for one IFC class: a filtered, columnar table with attribute/property/quantity columns, optional sort/group/subtotal rows, and CSV/JSON/Markdown/HTML output. Column values resolve through the same property/quantity resolver `export` uses and `--where` reuses `query`'s exact filter, so a schedule always agrees with the equivalent `query`/`export` invocation.

```bash
# Explicit columns, a property filter, JSON output
ifc-lite schedule tests/models/ara3d/AC20-FZK-Haus.ifc --type IfcDoor \
  --columns "Name, Mark=Tag, Width=Qto_DoorBaseQuantities.Width" \
  --where "Pset_DoorCommon.IsExternal=true" --format json

# A built-in preset — sensible columns with no other flags
ifc-lite schedule tests/models/ara3d/AC20-FZK-Haus.ifc --preset door

# Save the resolved definition, then reload it later with --spec
ifc-lite schedule tests/models/ara3d/AC20-FZK-Haus.ifc --preset door --save door-schedule.json
ifc-lite schedule tests/models/ara3d/AC20-FZK-Haus.ifc --spec door-schedule.json --format md
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--type <T>` | IFC class to schedule (e.g. `IfcDoor`); auto-prefixes `Ifc` like `query`/`export` |
| `--columns <spec>` | Comma-separated `Header=path` pairs; a bare `path` is its own header. `path` is an attribute name (`Name`, `Tag`, …), `PsetName.PropName`, or `QtoName.QtyName` |
| `--where <filter>` | Property filter: `PsetName.PropName=Value` (same resolver as `query --where`) |
| `--sort <spec>` | `"Header[:asc\|desc], ..."` — stable multi-key sort by column header; numeric when both cells parse as numbers, else string; missing values sort last |
| `--group-by <headers>` | `"Header, ..."` — orders rows so each group is contiguous (group key ascending, or `--sort`'s direction when the group header is also a sort key) |
| `--subtotals <spec>` | `"count \| sum:Header \| avg:Header \| min:Header \| max:Header, ..."` — a subtotal row after each group plus a grand total (grand total only, without `--group-by`) |
| `--preset <name>` | `door \| window \| space \| wall \| material-takeoff` — default `--type`/`--columns` (and a default sort/group for `space`/`material-takeoff`); an explicit flag overrides the preset's corresponding default |
| `--format <fmt>` | `csv` (default), `json`, `md`, or `html` |
| `--spec <file.json>` | Load a reusable schedule definition (`type`/`columns`/`where`/`sort`/`groupBy`/`subtotals`/`format`, plus an optional `preset` to start from); beats a `--preset` default, but an explicit flag still beats both |
| `--save <file.json>` | Write the schedule definition this invocation resolved to (after any `--preset`/`--spec` defaults are folded in), so it's self-contained and reloadable with `--spec` alone |

A missing value is an empty CSV/Markdown cell or a JSON `null`. CSV/Markdown/HTML cells are escaped for their format (RFC-4180 CSV escaping with a formula-injection guard, `|`/backslash/newline escaping for Markdown, full HTML-entity escaping for HTML), since model text is untrusted.

#### `schedule tasks` — IFC 4D Task Schedule Report

Read IFC 4D construction schedule entities (`IfcWorkPlan`, `IfcWorkSchedule`, `IfcTask`, `IfcTaskTime`, `IfcRelSequence`, `IfcWorkCalendar`) and report tasks with start/finish timestamps, dependency edges, and assigned products:

```bash
# Human-readable summary, work schedules, tasks, and dependencies
ifc-lite schedule tasks model.ifc

# Full machine-readable JSON report (work schedules, calendars, tasks, dependencies, diagnostics)
ifc-lite schedule tasks model.ifc --json

# Task-level CSV report
ifc-lite schedule tasks model.ifc --format csv
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--json` | Shorthand for `--format json` (cannot be combined with a different `--format`) |
| `--format <fmt>` | `table` (default), `json`, or `csv` |

Each task resolves `start` and `finish` within one coherent `IfcTaskTime` date family (`Schedule` → `Actual` → `Early` → `Late`), never mixing endpoints across families or fabricating dates from work-time durations, records which `IfcTaskTime` attribute supplied each value (`startSource` / `finishSource`), and preserves the full `taskTime` record in `--json`. Product assignments include both `IfcRelAssignsToProcess` inputs and `IfcRelAssignsToProduct` outputs. Sequence dependencies referencing missing or duplicate task `GlobalId`s are kept unresolved and flagged with an `unresolved-task-reference` warning rather than attached to an arbitrary match. On IFC2X3 models, task metadata, work schedule names, product links, and sequence edges are still reported along with a warning diagnostic explaining that `IfcScheduleTimeControl` dates, `IfcWorkControl` date/duration fields, and `IfcWorkCalendar` entities are not resolved.

---

### `diagnose-geometry` - Geometry Diagnostics

Run geometry extraction headlessly and report CSG / opening diagnostics: opening classification, per-reason failure breakdown, fast-path engagement, and the worst-failing host elements. This is the same diagnostics contract the viewer and server surface.

```bash
ifc-lite diagnose-geometry model.ifc
ifc-lite diagnose-geometry model.ifc --json
ifc-lite diagnose-geometry model.ifc --type IfcWall
ifc-lite diagnose-geometry model.ifc --product '0YvCT2_$X3_xJG3rzD8L_8'
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--product <id\|GUID>` | Narrow the worst-hosts detail to one product (express ID or GlobalId) |
| `--type <T>` | Narrow the worst-hosts detail to one IFC type |
| `--out <file>` | Write the report to a file |
| `--json` | Raw diagnostics object as JSON |

Aggregate counts always describe the whole file; `--product` / `--type` only narrow which per-product rows are shown.

---

### `extract-entities` - Isolate Entities

Pull selected entities out of a large IFC into a small, valid, viewable standalone model. Useful for reproducing a suspect element in isolation.

```bash
# By GlobalId or express ID (repeatable, or comma-separated)
ifc-lite extract-entities model.ifc --product '2O2Fr$t4X7Zf8NOew3FLKr' --out subset.ifc

# By type or storey
ifc-lite extract-entities model.ifc --type IfcWall --out walls.ifc
ifc-lite extract-entities model.ifc --storey "Level 2" --out level2.ifc
# --storey takes a GlobalId, #id, or the storey's exact Name (else its LongName).
# Quote names with leading or trailing spaces to preserve them. A name shaped
# like #42 still resolves as an ID. Use the intended storey's #id or GlobalId.
# Repeat --storey or use a comma-separated list such as "L01, L02".
# A bare number is a Name when no storey has that id; when it is both, use #id.

# Auto-triage: extract the N most unusual meshes
ifc-lite extract-entities model.ifc --detect --top 10 --out suspects.ifc

# Triage report only, no extraction
ifc-lite extract-entities model.ifc --detect --report --json

# Extract and open the result in the 3D viewer
ifc-lite extract-entities model.ifc --type IfcStair --out stairs.ifc --view
```

Selectors are combined. The standalone IFC includes the selected products, their referenced records, project context, spatial ancestors, openings and fillers, projections and surface features. It retains materials, property and quantity sets, types, templates, classifications, documents, libraries and approvals. Shared relationships list only retained objects.

If a damaged file names records that it does not have, the relationships between an element and its parts, openings and features leave those out. IFC2X3 requires an `OwnerHistory`: a relationship whose own is missing takes the one of its host, or keeps `$` if the host has none. The command warns about both on stderr.

> **Review the file before sharing.** Extraction can retain identifying information in shared definitions, spatial ancestors, hosted elements, owner histories and the STEP header. Use `ifc-lite anonymize` to remove identifying data and inspect the result.

**Flags:**

| Flag | Description |
|------|-------------|
| `--product <id\|GUID>` | Select specific products (repeatable or comma-separated) |
| `--type <T>` | Select every product of a type |
| `--storey <GUID\|name\|id>` | Select the storey and its elements: contained in it or in a space it aggregates (openings and parts follow their host); the placement chain decides only for elements no storey owns |
| `--detect` | Select the meshes a geometry-triage pass ranks most unusual |
| `--top <N>` | How many triage hits to keep (default 20, with `--detect`) |
| `--report` | Print the triage report without extracting (with `--detect`) |
| `--out <file>` | Output IFC file |
| `--view` | Open the extracted subset in the 3D viewer |
| `--port <N>` | Viewer port (with `--view`) |
| `--json` | Machine-readable output |

---

### `anonymize` - Anonymized Isolated Export

Pick a seed selection, expand it by relationship context (host walls,
openings/fillers, type objects, materials, aggregate parents/children, the
spatial containment chain up to `IfcProject`, and optionally structurally
connected neighbours), then export exactly that subset as a STEP file with
every project-identifying signal removed — while the geometry-relevant local
transformations (rotations in the placement chain, non-orthogonal cuts)
survive, so a parsing bug keeps reproducing without the source model ever
leaving your machine. Built on the same `collectRelatedEntities` /
`exportAnonymizedSubset` functions `@ifc-lite/export` exposes to a
TypeScript caller (see [Exporting](./exporting.md)).

```bash
# By type — every IfcWindow plus its host wall, opening, storey/building/site chain
ifc-lite anonymize model.ifc --type IfcWindow --out anon.ifc

# By express ID or GlobalId (repeatable, or comma-separated)
ifc-lite anonymize model.ifc --id 42,108 --out anon.ifc
ifc-lite anonymize model.ifc --guid '2O2Fr$t4X7Zf8NOew3FLKr' --out anon.ifc

# By storey
ifc-lite anonymize model.ifc --storey "Level 2" --out anon.ifc

# Narrow or widen the relationship context, and save the old->new GlobalId map
ifc-lite anonymize model.ifc --type IfcWindow --no-rel-associates-material --connect-depth 1 \
  --out anon.ifc --guid-map anon.guidmap.json --json
```

Selectors are unioned, and every one of them fails loudly on zero matches
(never a silent empty export). Names, property sets, and currency are
maximally-scrubbed by default and can be dialed back with a `--keep-*` flag.
`GlobalId` regeneration, owner-history scrubbing, georeferencing/address
removal, and root-placement zeroing are unconditional — there is no flag to
keep any of those as authored. See `AnonymizeOptions` in `@ifc-lite/export`
for the exact defaults. The GUID map links back to the original, identifying
model: `--guid-map` writes it to a separate file, never into the exported
`.ifc` itself, and it should not be shared alongside the export.

**Flags:**

| Flag | Description |
|------|-------------|
| `--id <N,...>` | Select specific entities by express ID (repeatable or comma-separated) |
| `--guid <G,...>` | Select specific entities by GlobalId (repeatable or comma-separated) |
| `--type <T>` | Select every entity of a type |
| `--storey <GUID\|name\|id>` | Select every entity contained in a storey |
| `--keep-psets` | Keep property sets on the selection instead of dropping them |
| `--keep-names` | Keep `IfcRoot` `Name`/`LongName`/`Description`/`Tag` as authored instead of pseudonymizing them |
| `--keep-other-names` | Keep `ObjectType`, `IfcProject.Phase`, and non-`IfcRoot` names (materials, surface styles, layers, profiles) as authored |
| `--keep-currency` | Keep `IfcMonetaryUnit.Currency` as authored instead of rewriting it to USD |
| `--no-rel-voids-element` | Don't expand between a selected host element and its openings (`IfcRelVoidsElement`) |
| `--no-rel-projects-element` | Don't expand between a selected host element and its projections (`IfcRelProjectsElement`) |
| `--no-rel-adheres-to-element` | Don't expand between a selected host element and its surface features (`IfcRelAdheresToElement`, IFC4X3) |
| `--no-rel-fills-element` | Don't expand the filler<->opening<->host chain (`IfcRelFillsElement`) |
| `--no-rel-defines-by-type` | Don't include a selected object's `IfcTypeObject` (`IfcRelDefinesByType`) |
| `--no-rel-associates-material` | Don't include a selected object's material assignment (`IfcRelAssociatesMaterial`) |
| `--no-rel-aggregates` | Don't walk `IfcRelAggregates` parents/children |
| `--no-rel-nests` | Don't walk `IfcRelNests` parents/children |
| `--connect-depth <N>` | BFS depth for `IfcRelConnectsPathElements` neighbours (default 0) |
| `--guid-map <file>` | Write the old->new GlobalId mapping to a separate JSON file |
| `--out <file>` | Output IFC file (required) |
| `--json` | Machine-readable summary (counts, warnings, pruned/zeroed entities) |

The spatial containment chain (storey -> building -> site -> `IfcProject`) is
always included and has no disabling flag — a file with no project is not a
valid reproduction of anything.

---

### `lod` — Lightweight LOD Artifacts

Generate lightweight geometry artifacts for previews, offline packaging, and
degraded delivery flows.

```bash
# LOD0 JSON envelopes
ifc-lite lod model.ifc --level 0 --out model.lod0.json

# LOD1 GLB + metadata
ifc-lite lod model.ifc --level 1 --out model.glb --meta model.lod1.json

# Machine-readable summary
ifc-lite lod model.ifc --level 1 --out model.glb --json
```

With `--level 0` and no `--out`, `--json` prints just the LOD0 document on stdout;
the summary is printed only when `--out` names where the document went.

`LOD0` produces JSON with:
- world-space bounding boxes
- transforms
- centroids
- IFC class and identity metadata

`LOD1` produces:
- a GLB geometry file
- a metadata JSON file with generation status and expressId mapping

If meshing fails, LOD1 tries to use boxes derived from LOD0. It never substitutes boxes for a project with an unusable length unit. LOD1 keeps geometry from valid projects and reports the omitted elements. If no geometry remains after a unit refusal, the command fails.

**Flags:**

| Flag | Description |
|------|-------------|
| `--level <N>` | `0` for JSON envelopes, `1` for GLB geometry |
| `--out <file>` | Output file (`required` for LOD1) |
| `--meta <file>` | Metadata file for LOD1 (default: derived from `--out`) |
| `--json` | Machine-readable summary to stdout |

---

### `ids` — IDS Validation

Validate an IFC file against IDS (Information Delivery Specification) rules.

```bash
ifc-lite ids model.ifc requirements.ids
ifc-lite ids model.ifc requirements.ids --json
ifc-lite ids model.ifc requirements.ids --locale de
```

Exit codes:
- `0` — all specifications passed (or were not applicable) and every check could be evaluated.
- `1` — at least one specification had a definite failure (or the IDS file declared zero specifications, or an input file could not be read).
- `2` — no specification had a definite failure, and at least one could not be evaluated (for example a dangling STEP reference, unresolved `UnitsInContext`, refused search pattern, or unverifiable restriction bound).

With `--json`, the output includes `summary.notEvaluatedSpecifications`, per-specification `notEvaluated` entries, and `warnings` when an IDS rule names an unknown IFC entity class or standard property.

**Flags:**

| Flag | Description |
|------|-------------|
| `--json` | Full validation report as JSON |
| `--locale <lang>` | Message language: `en`, `de`, `fr` |

#### IDS authoring subcommands

The same command also checks, formats, compares and explains IDS files on their own, with the
engines the IDS editor uses (`@ifc-lite/ids` audit, `@ifc-lite/ids-authoring`
lint). No model is needed.

```bash
# Is this a valid IDS 1.0 file? (XSD shape, IFC names, restriction coherence)
ifc-lite ids audit requirements.ids
ifc-lite ids audit requirements.ids --json

# Does it mean what the author intends? (46 rules available, 44 enabled by default; IDSL-ENT-003 and IDSL-SPEC-008 are opt-in)
ifc-lite ids lint requirements.ids
ifc-lite ids lint requirements.ids --rules IDSL-PROP-001,IDSL-VAL-001
ifc-lite ids lint requirements.ids --severity IDSL-SPEC-008=off --fail-on warning

# Canonical formatting, for readable git diffs
ifc-lite ids fmt requirements.ids            # formatted XML to stdout
ifc-lite ids fmt requirements.ids --check    # CI: exit 1 when the file would change
ifc-lite ids fmt requirements.ids --write    # rewrite in place

# What changed between two revisions? (exit 1 when they differ)
ifc-lite ids diff rev-a.ids rev-b.ids
ifc-lite ids diff rev-a.ids rev-b.ids --md > CHANGES.md

# Read it in plain language
ifc-lite ids explain requirements.ids --lang de --md
```

| Subcommand | Flags | Exit code |
|------------|-------|-----------|
| `audit <rules.ids>` | `--json` | 1 when the audit reports an error |
| `lint <rules.ids>` | `--json`, `--rules C,…` (only these rules), `--severity C=error\|warning\|info\|off,…` (override per rule), `--fail-on error\|warning\|info\|never` (default `error`) | 1 when a diagnostic at or above `--fail-on` remains |
| `fmt <rules.ids>` | `--check`, `--write` | 1 when `--check` finds a file that would change |
| `diff <before.ids> <after.ids>` | `--json`, `--md` | 1 when the documents differ |
| `explain <rules.ids>` | `--lang en\|de\|fr`, `--md` | 0 |

Every subcommand exits **2** on a usage error, an unreadable or unparseable
file, or a file this build cannot write without loss. `fmt` re-reads what it
writes and refuses (exit 2, naming the values) instead of dropping content:
the writer in this release does not yet carry some `info` fields (author,
version, date, …) or length, digit and conjunctive restrictions.

`diff` pairs specifications by identifier, then by name and applicability,
then by similarity, and facets the same way inside a pair. A renamed
specification or an edited requirement therefore reads as one change, not as
a removal plus an addition.

Lint output names each finding by its XML path, e.g.
`specifications[0].requirements[0].baseName`, and marks findings that have a
quick fix. Apply quick fixes in the IDS editor or through the MCP
`ids_apply_ops` tool; the CLI never rewrites content on its own. Model-aware
lint (`--model`) is not available yet.

---

### `bcf` — BCF Collaboration

Create, read, and manage BCF (BIM Collaboration Format) files.

```bash
# Create a new BCF topic
ifc-lite bcf create --title "Missing fire door" --description "Level 2, Room 201" --out topic.bcf

# List topics in a BCF file
ifc-lite bcf list topics.bcf

# Add a comment to a BCF file
ifc-lite bcf add-comment --file topics.bcf --text "Fixed in revision 3" --out updated.bcf
```

| Flag | Description |
|------|-------------|
| `--title <t>` | Topic title (`create`, required) |
| `--description <t>` | Topic description (`create`) |
| `--author <email>` | Author of the topic or comment (default `cli@ifc-lite.com`) |
| `--file <file.bcf>` | BCF file to add the comment to (`add-comment`, required) |
| `--text <t>` | Comment text (`add-comment`, required) |
| `--topic <guid>` | Topic to comment on (`add-comment`; default: the first topic) |
| `--out <file.bcf>` | Output BCF file (required for `create` and `add-comment`) |

---

### `clash` - Clash Detection

Detect geometric clashes between elements. Meshes the model headlessly, then runs the clash engine with either a single ad-hoc rule (`--a` / `--b`) or the standard discipline matrix (`--matrix`). Results can be exported as a BCF archive or as a flat CSV table for spreadsheets and BI tools.

```bash
# Standard discipline matrix
ifc-lite clash model.ifc --matrix
ifc-lite clash model.ifc --matrix --json

# Ad-hoc rule: ducts/pipes vs walls, 5 cm clearance
ifc-lite clash model.ifc --a "IfcDuct*|IfcPipe*" --b "IfcWall*" --mode clearance --clearance 0.05

# Export clashes as BCF topics
ifc-lite clash model.ifc --matrix --bcf clashes.bcf

# Export every clash as one CSV row (GlobalIds when the elements have them, plus types, names, storey, distance, review) for Excel / Power BI
ifc-lite clash model.ifc --matrix --csv clashes.csv
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--matrix` | Run the standard discipline matrix rules |
| `--a <pattern>` | Type pattern for set A (glob, `\|`-separated; default `*`) |
| `--b <pattern>` | Type pattern for set B |
| `--mode <m>` | `hard` (default) or `clearance` |
| `--tolerance <m>` | Penetration tolerance in metres (hard mode) |
| `--clearance <m>` | Required clearance in metres (clearance mode) |
| `--bcf <file>` | Write results as a BCF archive. Viewpoint cameras are in the model's IFC world coordinates, so other BCF tools frame the clash on georeferenced models too |
| `--group <g>` | BCF topic grouping: `cluster` (default), `rule`, `typePair`, `element` |
| `--bcf-status <s>` | Topic status for exported BCF topics |
| `--max-topics <N>` | Cap the number of BCF topics |
| `--csv <file>` | Write every clash as one row of an RFC 4180 CSV table: `ClashId, Rule, Status, Severity, Review, ReviewComment, ReviewUpdatedAt, GlobalIdA, GlobalIdB, KeyA, KeyB, ModelA, ModelB, TypeA, TypeB, NameA, NameB, StoreyA, StoreyB, PointX, PointY, PointZ, Distance, DistanceKind, Group`. Uncapped (the `--json` limit is a display cap); `GlobalId*` is empty for an element without an IfcGUID while `Key*` always carries the run's durable key |
| `--json` | JSON output (stdout carries exactly one JSON document; progress and geometry diagnostics go to stderr) |

---

### `create` — Create IFC Files

Generate IFC building elements from CLI flags or JSON input. Supports **29 element types** (28 elements plus `storey`, which emits a bare project skeleton) with property sets, quantities, materials, and colors.

> **Coordinates are storey-relative.** `--position`, `--start`, and `--end` are passed through unchanged to `@ifc-lite/create`, and every element is placed against the storey created by `--storey` / `--elevation`. The storey placement is what applies `--elevation`, exactly once — so an element standing on the floor of a storey created with `--elevation 3` takes `Z = 0`, not `Z = 3`.
>
> **Changed in `@ifc-lite/create` 2.0.0.** 21 of the 28 element types previously read these flags as world coordinates while the other 7 were already storey-relative, so a nonzero `--elevation` put them on two different datums. They are now uniformly storey-relative. If you were compensating by adding the elevation into `--position` / `--start` / `--end` yourself, drop it — otherwise the element lands at twice the elevation. Nothing changes when `--elevation` is `0` or omitted (the default).

```bash
# Basic elements
ifc-lite create wall --start 0,0,0 --end 5,0,0 --height 3 --thickness 0.2 --out wall.ifc
ifc-lite create slab --width 10 --depth 8 --thickness 0.3 --out slab.ifc
ifc-lite create column --position 0,0,0 --height 3 --width 0.3 --depth 0.3 --out column.ifc
ifc-lite create beam --start 0,0,3 --end 5,0,3 --width 0.2 --height 0.4 --out beam.ifc

# Stairs, roofs, doors, windows
ifc-lite create stair --number-of-risers 12 --riser-height 0.175 --tread-length 0.28 --width 1.2 --out stair.ifc
ifc-lite create roof --width 10 --depth 8 --thickness 0.25 --position 0,0,3 --out roof.ifc
ifc-lite create gable-roof --width 10 --depth 8 --slope 0.5 --thickness 0.25 --out gable.ifc
ifc-lite create door --width 0.9 --height 2.1 --position 0,0,0 --out door.ifc
ifc-lite create window --width 1.2 --height 1.5 --position 0,0,1 --out window.ifc

# Structural elements
ifc-lite create footing --width 2 --depth 2 --height 0.5 --predefined-type PAD_FOOTING --out footing.ifc
ifc-lite create pile --length 10 --diameter 0.6 --position 0,0,0 --out pile.ifc
ifc-lite create ramp --width 1.5 --length 5 --thickness 0.2 --rise 0.5 --out ramp.ifc
ifc-lite create railing --start 0,0,0 --end 5,0,0 --height 1.0 --out railing.ifc
ifc-lite create member --start 0,0,0 --end 3,0,3 --width 0.1 --height 0.1 --out brace.ifc

# Special elements
ifc-lite create space --width 5 --depth 4 --height 3 --long-name "Living Room" --out room.ifc
ifc-lite create curtain-wall --start 0,0,0 --end 10,0,0 --height 3 --out curtain.ifc
ifc-lite create furnishing --width 1 --depth 0.6 --height 0.8 --name "Desk" --out desk.ifc
ifc-lite create proxy --width 1 --depth 1 --height 1 --name "Unknown Element" --out proxy.ifc
ifc-lite create plate --width 2 --depth 1 --thickness 0.01 --out plate.ifc

# Advanced profiles
ifc-lite create circular-column --radius 0.15 --height 3 --out col.ifc
ifc-lite create hollow-circular-column --radius 0.3 --wall-thickness 0.02 --height 3 --out hcol.ifc
ifc-lite create i-shape-beam --overall-width 0.2 --overall-depth 0.4 --web-thickness 0.01 --flange-thickness 0.015 --out ib.ifc
ifc-lite create l-shape-member --depth 0.1 --width 0.1 --thickness 0.01 --out lm.ifc
ifc-lite create t-shape-member --flange-width 0.15 --depth 0.15 --web-thickness 0.008 --out tm.ifc
ifc-lite create u-shape-member --depth 0.15 --flange-width 0.08 --web-thickness 0.008 --out um.ifc
ifc-lite create rectangle-hollow-beam --xdim 0.1 --ydim 0.2 --wall-thickness 0.005 --out rhb.ifc

# With property sets, materials, and colors
ifc-lite create wall --out w.ifc \
  --pset '{"Name":"Pset_WallCommon","Properties":[{"Name":"IsExternal","NominalValue":true}]}'
ifc-lite create wall --out w.ifc \
  --material '{"Name":"Concrete","Category":"Structural"}'
ifc-lite create wall --out w.ifc --color 0.8,0.2,0.2

# From JSON (pipe-friendly)
echo '{"Start":[0,0,0],"End":[10,0,0],"Height":3,"Thickness":0.2}' \
  | ifc-lite create wall --from-json --out wall.ifc
```

**Supported element types:**

| Category | Types |
|----------|-------|
| Walls | `wall`, `curtain-wall` |
| Floors/Roofs | `slab`, `roof`, `gable-roof` |
| Columns | `column`, `circular-column`, `hollow-circular-column` |
| Beams | `beam`, `i-shape-beam`, `rectangle-hollow-beam` |
| Members | `member`, `l-shape-member`, `t-shape-member`, `u-shape-member` |
| Openings | `door`, `window` (`wall-door`, `wall-window` fail in single-element CLI `create` — create the host wall first with `IfcCreator` from `@ifc-lite/create`, then call `addIfcWallDoor` or `addIfcWallWindow`) |
| Circulation | `stair`, `ramp`, `railing` |
| Foundation | `footing`, `pile` |
| Other | `space`, `plate`, `furnishing`, `proxy`, `storey` (bare project skeleton) |

**Common Flags:**

| Flag | Description |
|------|-------------|
| `--start <x,y,z>` | Start point (walls, beams, railings) |
| `--end <x,y,z>` | End point (walls, beams, railings) |
| `--position <x,y,z>` | Position (columns, doors, slabs, etc.) |
| `--height <N>` | Element height |
| `--width <N>` | Element width |
| `--depth <N>` | Element depth |
| `--thickness <N>` | Element thickness |
| `--name <str>` | Element name |
| `--description`, `--object-type`, `--tag`, `--long-name`, `--predefined-type`, `--operation-type`, `--partitioning-type`, `--proxy-type` | IFC text attributes (`Description`, `ObjectType`, `Tag`, ...), where the element type has them |
| `--length`, `--radius`, `--diameter`, `--wall-thickness`, `--slope`, `--rise`, `--overhang`, `--direction`, `--xdim`, `--ydim`, profile flags (`--overall-width`, `--overall-depth`, `--web-thickness`, `--flange-thickness`, `--flange-width`, `--fillet-radius`), stair flags (`--number-of-risers`, `--riser-height`, `--tread-length`) | Numeric shape parameters for the types that use them |
| `--project <str>` | Project name |
| `--storey <str>` | Storey name |
| `--elevation <N>` | Storey elevation |
| `--pset <json>` | Add property set (JSON). Text under a numeric `Type` is written as the number it states and blank text as no value; any other text is an error, and so is a fraction, as text or as a number, under an integer type |
| `--qset <json>` | Add element quantity (JSON). Each `Value` must be a finite number of at least 0; anything else is an error. `Kind` is the quantity class, such as `IfcQuantityArea`. The file is IFC4, so an `IfcQuantityCount` can have a fraction |
| `--material <json>` | Add material (JSON) |
| `--color <r,g,b>` | Set color (0-1 per channel) |
| `--from-json` | Read parameters from stdin JSON |
| `--wall-id <expressId>` | Host wall for `wall-door` / `wall-window` (required for those two). Each `create` call builds a new model with one element, so no wall with that ID exists yet and these two types currently fail with `Unknown wallId`. Use the SDK (`addIfcWall`, then `addIfcWallDoor` / `addIfcWallWindow` on the same `IfcCreator`) for hosted doors and windows. |
| `--is-rectangular` | Rectangular instead of circular section (`pile`) |
| `--out <file>` | Output IFC file (required unless `--viewer` is given) |
| `--viewer <port>` | Stream the created geometry to a running viewer (`ifc-lite view`) |
| `--json` | Output creation stats as JSON |

---

### `mutate` - Modify Properties

Modify properties or attributes of IFC entities and save the result as a new file.

```bash
# Set a property on one entity
ifc-lite mutate model.ifc --id 42 --set Pset_WallCommon.IsExternal=true --out out.ifc

# Set an attribute (no dot = attribute)
ifc-lite mutate model.ifc --id 42 --set Name=TestWall --out out.ifc

# Rename a set, rename a member, then move it to another set
ifc-lite mutate model.ifc --id 42 --rename Specs=Safety \
  --rename Safety.Rating=Safety.FireRating \
  --rename Safety.FireRating=Compliance.FireRating --out out.ifc

# Bulk: all walls matching a filter
ifc-lite mutate model.ifc --type IfcWall --where "Pset_WallCommon.IsExternal=true" \
  --set Pset_WallCommon.FireRating=REI60 --out out.ifc
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--id <N>` | Target a single entity by express ID |
| `--type <T>` | Target all entities of a type |
| `--where <filter>` | Narrow `--type` targets: `Pset.Prop<op>Value` (`=`, `!=`, `>`, `<`, `>=`, `<=`, `contains`) |
| `--set <P=V>` | Set a property (`Pset.Prop=Value`) or attribute (`Name=Value`). Repeatable. |
| `--rename <old=new>` | Rename a set (`A=B`), rename a member (`A.X=A.Y`), or move a member (`A.X=B.X`). Repeatable. |
| `--out <file>` | Output file (required) |
| `--json` | Mutation stats as JSON |

Supply at least one `--rename` or `--set`. Renames run in order before value edits. The first dot separates the set name from the member name. Spaces around each name are trimmed. Select the type object itself to edit its directly owned sets. Other owners of a shared set keep their original data.

A move creates a missing destination set and removes an emptied source set. With `--type`, each rename skips owners missing its source set or property. The command reports each skip on stderr or in the JSON `skipped` array with the express ID and reason. The JSON `mutated` count includes each changed owner once. Later edits still apply to the full selection.

Warnings of the export go to stderr, or to `stats.warnings` with `--json`. One of them names a value that was not written as given: a whole number from 1e21 cannot be written, so its property has no value in the file.

With `--id`, a missing source is an error. Ambiguous sources, predefined sets and occupied destinations still stop the command before it writes output.

---

### `derive-structural` - Derive a structural analysis model

Derive an `IfcStructuralAnalysisModel` from the physical model in the same file: beams, columns and members become curve members on their axis, slabs and walls become surface members on their mid-plane, member ends within the tolerance share a node, and footings or piles carry supports. Axes run through section centres, so a beam stops at a column face and a column top stops below the beam axis: a free member end moves along its own axis (never sideways) to meet another member's axis when that is within the joint reach, and a member met in its interior is split there. The report lists every moved end with the distance, and every end left free. When no footing carries a node, supports are guessed and the report flags them (rule below). A file that already has an analysis model is refused unless `--analysis-model-exists add`. Every member and node is linked to its physical element with `IfcRelAssignsToProduct`. Elements that already have a structural counterpart are skipped, so running it again writes nothing. Elements it cannot idealise (tessellated bodies, curved sweeps, non-rectangular walls) are skipped and listed with the reason. Works on IFC2X3, IFC4 and IFC4X3.

Guessed supports:

- They go at the lowest level of the whole load-bearing structure.
- Flat members at that level join into runs; a lowest-level node with no flat member is a run of its own.
- A bearing point is a node of a run where:
  - a load-bearing member drawn down to the level rises;
  - a load-bearing curve member already linked to a structural item rises from the level at the node, or just past it on the line of a flat member ending there, within the joint reach; or
  - a load-bearing wall or slab, or a footing, reaches the flat member's underside there from below (one the beam frames into counts).
- A run with at least two bearing points apart, not all on one line unless the run is, is supported only at them, so its overhangs stay cantilevers. Any other run is supported at every node.
- A member drawn starting more than the tolerance above the lowest level, such as a post or a column drawn from a deep run's top face, rests on the run and does not by itself make its node a bearing point. Check guessed supports where columns stand on ground beams.

```bash
ifc-lite derive-structural model.ifc --out analytical.ifc
ifc-lite derive-structural model.ifc --dry-run --json
ifc-lite derive-structural model.ifc --tolerance 0.1 --support fixed --out analytical.ifc
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--out <file>` | Output IFC with the analysis model (omit with `--dry-run`) |
| `--tolerance <m>` | Member ends closer than this share a node, in metres (default 0.05) |
| `--load-bearing-unknown <p>` | Elements without `LoadBearing`: `include` (default, reported as assumed) or `skip` |
| `--support <type>` | Support condition: `pinned` (default) or `fixed` |
| `--joint-reach <m>` | How far a free member end may move along its axis to meet another member, in metres (default: half that member's larger section dimension plus the tolerance; never below the tolerance) |
| `--analysis-model-exists <p>` | When the file already has an analysis model: `refuse` (default) or `add` the missing members to a new one |
| `--dry-run` | Plan and report only; write nothing |
| `--json` | Report as JSON: counts, existing analysis models, skipped elements with reasons, guessed supports, moved ends, free ends, unconnected member ends |

Scripts reach the same steps through `bim.store.planStructuralDerivation(modelId, options)` and `bim.store.deriveStructuralAnalysisModel(modelId, options)`.

---

### `generate-spaces` - Derive IfcSpace

Derive IfcSpace volumes from the building's walls (room footprints), using storey datums for floor-to-floor height, and write the augmented IFC.

```bash
ifc-lite generate-spaces model.ifc --out with-spaces.ifc
ifc-lite generate-spaces model.ifc --storey "Level 1" --out l1.ifc
ifc-lite generate-spaces model.ifc --dry-run --json
ifc-lite generate-spaces model.ifc --list-storeys
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--out <file>` | Output IFC with the new IfcSpace entities (omit with `--dry-run`) |
| `--storey <id\|name\|all>` | Storey express ID, name substring, or `all` (default) |
| `--snap <m\|auto>` | Corner-closing tolerance in metres, or `auto` (default) |
| `--height <m\|auto>` | Space height in metres, or `auto` = floor-to-floor (default) |
| `--top-height <m>` | Height for the topmost storey under `auto` (default 3) |
| `--min-area <m2>` | Drop regions below this area (default 0.5) |
| `--name-pattern <p>` | Name template; `{n}` = index, `{storey}` = storey name |
| `--predefined-type <t>` | IfcSpacePredefinedType (default `INTERNAL`) |
| `--boundary <mode>` | Space boundary vs walls: `center`, `inner` (default), `outer` |
| `--divider-type <t>` | Extra element type to treat as a wall divider (repeatable) |
| `--dry-run` | Detect and report only; write nothing |
| `--force` | Re-derive even if the model already has generated spaces (may duplicate) |
| `--list-storeys` | List storeys (ID, name, elevation) and exit |
| `--json` | Machine-readable output |

---

### `storey` - Author Storeys

List, add, rename, re-level and delete `IfcBuildingStorey` in an IFC file, through the same `bim.store` path as the viewer's storey manager and the MCP `storey_*` tools. Geometry follows storeys. A storey's contents move with it, walls attached to the storey above resize, and stairs that land on a moved storey are refit. Any refusal is reported before anything is written.

```bash
ifc-lite storey model.ifc list
ifc-lite storey model.ifc add --from "Level 1" --out with-level-2.ifc
ifc-lite storey model.ifc add --name "Basement" --elevation -3 --out basement.ifc
ifc-lite storey model.ifc edit --storey "Level 1" --floor-height 3.5 --out raised.ifc
ifc-lite storey model.ifc edit --storey "Level 2" --elevation 3.8 --dry-run
ifc-lite storey model.ifc delete --storey "Level 2" --move-to "Level 1" --out merged.ifc
ifc-lite storey model.ifc add --name "Mezzanine" --elevation 1.5 --dry-run --json
ifc-lite storey model.ifc constrain --element 100 --top storeyAbove --out attached.ifc
ifc-lite storey model.ifc constrain --element 100 --top slab --target 200 --out attached.ifc
ifc-lite storey model.ifc copy --ids 100,101 --to "Level 2" --to "Level 3" --out copies.ifc
```

`--elevation` moves only that storey. `--floor-height` sets the gap to the storey above, and every storey above in the same building shifts by the same amount. A storey is named by its exact name (letter case is a fallback), or `#<express id>`; a bare number is read as the express ID unless a storey also has that name, which is refused as ambiguous. Lengths are metres.

**Flags:**

| Flag | Description |
|------|-------------|
| `--out <file>` | Output IFC (omit with `--dry-run`) |
| `--name <n>` / `--elevation <m>` | Name and elevation of a storey to add; `--name` also renames |
| `--building <id>` | The building a `--name`/`--elevation` storey joins, in a model with several (`--from` uses its storey's building) |
| `--from <storey>` / `--below` | Add above (or below) a storey with its neighbours' naming and spacing |
| `--storey <storey>` | The storey to rename, edit or delete |
| `--floor-height <m>` | New floor-to-floor height of `--storey` |
| `--move-to <storey>` | Delete, moving the contents to this storey (same identity and position) |
| `--delete-contents` | Delete the storey and everything it holds |
| `--element <id>` / `--top <kind>` | Constrain an element top: `fixed`, `storeyAbove`, `storey`, `slab` or `roof` (walls) |
| `--target <id-or-storey>` | Target storey name/ID for `--top storey`, or slab/roof express ID |
| `--ids <id,...>` / `--to <storey>` | Copy selected products to each target floor; repeat `--to` for more floors |
| `--dry-run` | Return the canonical add/edit/delete plan or preview constrain/copy in memory; write no file |
| `--json` | Machine-readable output |

An add dry-run with `--json` includes `refusal`, `bindings` and `unresized` from `bim.store.planAddStorey`. Copy output includes the selected refs per storey and any unattached-top notices. A top constraint is saved in the IFC and follows later storey edits after reopening.

---

### `merge` — Merge IFC Files

Combine multiple IFC files into a single federated model.

```bash
# Merge two files
ifc-lite merge arch.ifc struct.ifc --out federated.ifc

# Merge multiple files with schema conversion
ifc-lite merge file1.ifc file2.ifc file3.ifc --schema IFC4 --out merged.ifc

# JSON output with stats
ifc-lite merge a.ifc b.ifc --out merged.ifc --json

# Mixed units: rescale every model into the first file's unit (one single-unit project)
ifc-lite merge metric.ifc imperial.ifc --unit-reconciliation normalize --out merged.ifc
```

The merger unifies spatial hierarchy (sites, buildings, storeys) by name and elevation, and offsets entity IDs to avoid collisions. Models that share the first file's length, plane angle, area and volume units merge into a single IfcProject; a model with another length unit, or with values in another plane angle, area or volume unit, is federated (kept as its own project). `--unit-reconciliation normalize` rescales a model with another length unit into the first file's units, areas and volumes included. It converts nothing in a model with the same length unit: one whose areas or volumes alone are in another unit is merged with its numbers as they are, and a warning names those units. Angles are never converted, so a model with values in another plane angle unit stays its own project (see [Mixed units](exporting.md#mixed-units)). Values in other units, such as mass or currency, are not converted; a warning names the units that differ. The per-container matching strategy can be pinned down with `--merge-sites` / `--merge-buildings` / `--merge-storeys` (see [Spatial matching strategy](exporting.md#spatial-matching-strategy)).

**Flags:**

| Flag | Description |
|------|-------------|
| `--schema <ver>` | Target STEP schema (default `IFC4`). Accepts `IFC2X3`, `IFC4`, `IFC4X1`, `IFC4X2`, `IFC4X3`, `IFC5` and recognized revisions such as `IFC4X3_ADD2` |
| `--unit-reconciliation <mode>` | Mixed-unit handling: `auto` (default, federate differing units), `normalize` (rescale models with another length unit into the first file's units; angles are not converted), `assume-shared` (force one project without rescaling) |
| `--merge-sites <mode>` | IfcSite matching across models: `single` (unify iff each model has exactly one site, Name ignored) or `by-name` (Name match only, no single-instance fallback). Omitted: Name match, else single-instance fallback |
| `--merge-buildings <mode>` | Same modes as `--merge-sites`, applied to IfcBuilding |
| `--merge-storeys <mode>` | IfcBuildingStorey matching within the matched building: `by-name`, `by-elevation` (nearest, at most 0.5 m apart), or `by-name-then-elevation` (default) |
| `--drop-empty-containers` | Leave out spatial containers (site, building, storey, space) the merge finds holding nothing — the "Merge Projects" recipe step matching alone does not cover. Off by default |
| `--out <file>` | Output file (required) |
| `--json` | Print merge statistics, including entity counts and warnings, as JSON on stdout |

---

### `convert` — Schema Conversion

Convert an IFC file between schema versions.

```bash
ifc-lite convert model.ifc --schema IFC4 --out model-ifc4.ifc
ifc-lite convert old-model.ifc --schema IFC4X3 --out modern.ifc
ifc-lite convert model.ifc --schema IFC2X3 --out legacy.ifc --json
ifc-lite convert model.ifc --schema IFC5 --out model.ifcx
ifc-lite convert model.ifcx --schema IFC4 --out restored.ifc
ifc-lite convert investigation.ags --out boreholes.ifc --json
```

Selecting the loaded STEP schema saves the original STEP bytes, including the source header, when the source has a standard STEP terminator within the tail check (otherwise it falls back to the regular writer). Unfiltered `export --format ifc` preserves those bytes under the same conditions when the schema stays the same.

Converting STEP to `--schema IFC5` emits an IFCX (JSON) document with native IFC5 entities alongside inline-schema-declared `ifclite::step::*` provenance (`preserveStep: true`). Converting that `.ifcx` back to its preserved STEP schema restores the STEP model losslessly (reconciling edits to `bsi::ifc::prop::Name`, `bsi::ifc::prop::Description`, and `ifclite::deleted`), while targeting a different STEP schema (`IFC2X3`, `IFC4`, or `IFC4X3`) reconstructs the preserved STEP first and then applies standard cross-schema conversion with its loss report and warnings. The CLI preserves geometry in STEP provenance for restoration. The native IFCX entities carry no meshes.

Native `.ifcx` documents (without STEP provenance) convert to schema-valid IFC4 STEP (`IfcProject`, spatial hierarchy, concrete IFC4 elements, native `IfcTriangulatedFaceSet` meshes, styles, materials, and properties) with a structured `IfcLite_IfcxDocument` property set referencing those native meshes so converting back to `--schema IFC5` restores the original IFCX losslessly.

For native IFCX, choose `--ifcx-mode products` when the receiving application needs IFC product types, ports and typed properties. Both flag forms work.

```bash
ifc-lite convert products.ifcx --schema IFC4 --ifcx-mode products --out products.ifc
ifc-lite convert products.ifcx --schema IFC4X3 --ifcx-mode=products --out products-4x3.ifc --json
```

| Mode | What the IFC file contains | Can you restore the original IFCX? |
|------|----------------------------|------------------------------------|
| `embed` (default) | The IFCX document, including product types and ports that remain inside the document | Yes |
| `products` | IFC4 or IFC4X3 entities for product types, occurrences, shared geometry, ports, materials, classifications, catalogue data and typed properties | No |

The [product writer](exporting.md#ifcx-with-parametric-products-to-ifc4-or-ifc43) uses the geometry stored in [ifcx-param](https://www.npmjs.com/package/ifcx-param) files. It reports omissions such as colours, georeferencing and openings on stderr or in the JSON `warnings` array. Each warning gives the node path. The prefix `dropped` means a whole node was omitted, `loss` means a detail changed or was omitted, and `notice` gives additional information.

If a shape listed in `outputDigest` is missing, lacks a valid bake marker, is stored at a content path that does not match its digest, or disagrees with its checksum, `--ifcx-mode products` exits with code 1 before writing the output, including with `--json` or `--ifcx-geometry solids`. The error on stderr names the element path and the affected output. Regenerate the stored geometry in the authoring tool and retry. Absent checksums, checks that could not finish and port digest problems remain warnings.

Product export uses the stored triangles by default. To evaluate the embedded definitions and write extrusions and revolutions, add `--ifcx-geometry solids`. When a representation needs a boolean operation or a supplied mesh, the writer keeps its stored triangles and reports why. A source hash mismatch excludes the occurrence from the file.

```bash
ifc-lite convert products.ifcx --schema IFC4X3 --ifcx-mode products --ifcx-geometry solids --out solids.ifc
```

Handles entity type mapping automatically (e.g., `IfcWallStandardCase` → `IfcWall` when upgrading from IFC2X3 to IFC4). An IFC4X3 target is declared as `FILE_SCHEMA(('IFC4X3_ADD2'))`, the ISO 16739-1:2024 identifier for the layouts ifc-lite writes (see [which schema identifier is written](exporting.md#which-schema-identifier-is-written)).

**Flags:**

| Flag | Description |
|------|-------------|
| `--schema <ver>` | Target schema: `IFC2X3`, `IFC4`, `IFC4X3`, `IFC5` (required for IFC/IFCX; optional for AGS 4 files, which default to `IFC4X3`) |
| `--ifcx-mode <mode>` | For an IFCX file to IFC: `embed` (default) or `products` |
| `--ifcx-geometry <geometry>` | With `--ifcx-mode products`, choose `stored` (default) or `solids` |
| `--crs <name>` | AGS 4 only: override or supply `IfcProjectedCRS.Name` (e.g. `EPSG:27700`) |
| `--diameter <m>` | AGS 4 only: default borehole diameter in metres when `HDIA` is absent (default `0.15`) |
| `--no-rebase` | AGS 4 only: keep raw map Eastings/Northings on borehole placements instead of rebasing into `IfcMapConversion` |
| `--out <file>` | Output file (required) |
| `--json` | Output conversion stats as JSON |

AGS 4 ground investigation inputs (`.ags` or `"GROUP",`-prefixed text) convert directly to IFC4X3 (`IfcBorehole` contained in `IfcSite`, aggregating `IfcGeotechnicalStratum` cylinder layers with materials, property sets for location/geology/samples/tests/water levels, base quantities, and `IfcProjectedCRS` + `IfcMapConversion` when a CRS is declared or passed via `--crs`). Every AGS 4 group present in the input that is not mapped is listed in `unusedGroups` (and stderr). Input size and cardinality limits are enforced with named `Ags4Error` failures. With `--json`, an AGS 4 conversion writes `file`, `sourceFormat` (`"AGS4"`), `targetSchema` (`"IFC4X3"`), `fileSize`, `coverage`, `crs`, `unusedGroups`, and `warnings` to stdout.

For IFC/IFCX conversions, `--json` writes `file`, `sourceSchema`, `targetSchema`, `fileSize`,
and a `lossReport` array. Each entry keeps its summary fields: `type`,
`targetType`, `kind`, `count`, `expressIds`, and `droppedAttributes`. When records
of one type have different conversion outcomes, the entry also includes
`recordGroups`. Each group has `expressIds`, `count`, and `droppedAttributes`, plus
`targetType` when it overrides the entry target. These match the separate
groups printed in the text report.
Use these groups for per-record details; the entry-level fields remain the
summary for existing consumers. Entries without distinct groups omit
`recordGroups`.


---

### `diff` — Compare IFC Files

Compare two IFC files and report differences.

```bash
# Type-level comparison
ifc-lite diff model-v1.ifc model-v2.ifc

# With entity-level comparison by GlobalId
ifc-lite diff model-v1.ifc model-v2.ifc --by-entity

# JSON output
ifc-lite diff model-v1.ifc model-v2.ifc --json
```

Reports:

- Entity count differences
- Type-level additions/removals
- GlobalId-based entity tracking (with `--by-entity`)

**Flags:**

| Flag | Description |
|------|-------------|
| `--by-entity` | Compare every `IfcObjectDefinition` by GlobalId (added / removed / common) |
| `--by-content` | Per-entity comparison via the `@ifc-lite/diff` engine, pairing re-GUIDed elements by content |
| `--geometry` | Run the wasm mesh pass and attach world geometry hashes/boxes/volumes (implies `--by-content`; falls back to data-only with a warning if the wasm runtime isn't built) |
| `--split-merge` | Opt into the split/merge detector (implies `--by-content`; needs `--geometry` to produce claims) |
| `--successors` | Opt into the successor-match detector (implies `--by-content`; needs `--geometry` to produce claims) |
| `--identity-out <file>` | Write the accepted matches to an identity-map sidecar (implies `--by-content`) |
| `--identity-in <file>` | Replay a sidecar's claims so those elements are matched by key (implies `--by-content`) |
| `--key-from <Tag\|Pset.Prop>` | Key the comparison on an authored identifier instead of GlobalId (implies `--by-content`) |
| `--lineage-out <file>` | Write the lineage this comparison establishes, for `rekey` (implies `--by-content`) |
| `--lineage-in <file>` | Replay a lineage's one-to-one entries and carry the rest forward (implies `--by-content`) |
| `--accept <map.json>` | Fold reviewed claims into lineage: `successor:*` reasons become `replaced`; other accepted identities become `identity` |
| `--json` | JSON output |

Both comparison modes cover the same entities: every `IfcObjectDefinition` in the file. See [what gets compared](#what-gets-compared) below.

#### Re-GUIDed models: `--by-content` and the identity map

A model re-exported from scratch by another tool gets entirely new GlobalIds, so the comparison above reports the whole file as deleted-and-added. `--by-content` runs the real diff engine with content-keyed matching instead, and can write the matches it accepted into a sidecar you review once and replay afterwards:

```bash
# Run 1: recognise the re-GUIDed elements and write the claims down.
ifc-lite diff model-v1.ifc model-v2.ifc --by-content --identity-out renames.json

# Review renames.json, then replay it — those elements are now matched by key.
ifc-lite diff model-v1.ifc model-v2.ifc --identity-in renames.json
```

The sidecar pins the SHA-256 of both files, and `--identity-in` refuses a map that was verified against a different pair. Nothing in the files is ever rewritten: an identity map is a reviewable claim alongside the models, not an edit to them. Without `--geometry` this path compares **data only**, so every unambiguous match reports as `renamed`; add `--geometry` (and `--split-merge` / `--successors`) to attach world geometry and tell `moved`/`reshaped` apart, and to produce split/merge and successor claims. See [Model Diff](model-diff.md#identity-maps) for the full semantics.

`--identity-out` and `--lineage-out` refuse to write over either input model.

#### Authored keys and lineage

When the model maintains an identifier on purpose — an asset code in a property set, a stable `Tag` — `--key-from` keys the comparison on it, and a redrawn element keeps its key. `--lineage-out` writes the one-to-many record `rekey` consumes when an element was split or merged:

```bash
ifc-lite diff model-v1.ifc model-v2.ifc --key-from Pset_Asset.AssetId --lineage-out lineage.json
```

See [Stable Element Identity](stable-identity.md) for the workflow end to end.

#### What gets compared

Both `--by-entity` and `--by-content` compare every `IfcObjectDefinition` in the file — every `IfcObject` (products, but also tasks, actors, controls, resources and groups), plus `IfcTypeObject` and `IfcProject`. The other two `IfcRoot` branches are left out on purpose: an `IfcRelationship` is identified by its endpoints rather than in its own right, and a property set's contents are already part of its owner's comparison, so including it would report every edited property twice.

Membership comes from the schema inheritance chain, so an entity that is not an `IfcRoot` at all — a material, a surface style, a classification, a projected CRS — is not compared under its name, and a schedule task or actor is compared even though it carries no geometry. The chain is read from every schema ifc-lite bundles (IFC2X3, IFC4 and IFC4X3), so a class that only one of them declares — `IfcMove` and `IfcSpaceProgram` in IFC2X3, `IfcRoad` and `IfcAlignment` in IFC4X3 — is classified as what it is, not as an unknown. One consequence is deliberate: a vendor-specific `IfcRoot` subtype that no IFC schema declares is not compared unless its class name ends in `Type`, because there is no chain to prove it is an object rather than a resource.

---

### `git-diff` & `git-setup` — Semantic IFC Diffs in Git

Configure a standard Git repository so `git diff` renders element-level semantic changes (attributes, property sets, quantities, materials, type assignments, classifications, spatial containment, GlobalId content matches, and IFC Z-up geometry/placement) instead of raw STEP line churn.

```bash
# Dry-run: print .gitattributes and git config snippet without writing
ifc-lite git-setup

# Write .gitattributes (*.ifc diff=ifc) and local .git/config (diff.ifc.command)
ifc-lite git-setup --write

# Override an existing conflicting .gitattributes rule or diff.ifc.command
ifc-lite git-setup --write --force

# Run directly on two files (or automatically via `git diff` after setup)
ifc-lite git-diff old.ifc new.ifc
ifc-lite git-diff old.ifc new.ifc --json
```

`git-setup` installs only the read-only external diff driver (`*.ifc diff=ifc` and `diff.ifc.command`). In `--global` mode, it updates the resolved user global attributes file (`core.attributesfile` via `git config --global --includes`, or Git's default `$XDG_CONFIG_HOME/git/attributes` / `~/.config/git/attributes` without rewriting `core.attributesfile`) and refuses to modify a system-configured shared attributes file. Before writing, it refuses symlinked `.gitattributes` targets, existing conflicting Git `diff` attributes on `sample.ifc`, tracked `.ifc` files, or narrower `.ifc` globs (such as `models/*.ifc`, `**/*.ifc`, `*.[iI][fF][cC]`, macros, and subfolder `.gitattributes`), and differing `diff.ifc.command` values unless `--force` is passed. It preserves non-UTF-8 bytes when appending, shell-quotes a single `--command` executable path containing spaces or metacharacters (multi-word `--command` values such as `node /path/cli.js` must quote their own arguments), and verifies the resulting `diff` attribute with `git check-attr`.

`git-diff` accepts direct two-file calls (`<old.ifc> <new.ifc>`) as well as Git's 1-argument (unmerged/conflicted path during `git diff --cached`), 7-argument, and 9-argument (rename) external diff invocations, dispatching Git's fixed-arity calls before global CLI flag parsing so tracked filenames resembling options (such as `--out=x.ifc` or `--help`) work safely. Displacements are reported in IFC Z-up coordinates (`dx`, `dy`, `dz`). Uncompressed `.ifczip` size limits (`--max-bytes`, default 256 MiB) are enforced during ZIP extraction, Latin-1 STEP files are decoded without collapsing extended characters, and terminal control characters from model strings are escaped in human-readable output.

**Git workflow notes and limits:**
- **Patches (`git diff > file.patch`)**: with an external diff driver active, `git diff` emits the human-readable semantic report rather than a Git patch (`git apply` will skip the IFC change). Use `git diff --no-ext-diff > file.patch` whenever generating patches.
- **`git show` and `git log -p`**: Git disables external diff drivers in `show` and `log` by default; pass `--ext-diff` (`git show --ext-diff`, `git log -p --ext-diff`) to view semantic IFC diffs there.
- **Unreadable / oversized files**: a corrupt, non-STEP, or over-limit IFC file causes `git-diff` to exit 2, which stops Git from diffing subsequent files in the same `git diff` invocation.
- **Comparison scope & tolerances**: `git-diff` compares elements, attributes, properties, quantities, materials, type assignments, classifications, spatial containment, and geometry; other IFC data (for example presentation styles/colours, `IfcMapConversion`, `FILE_SCHEMA`/STEP headers, `OwnerHistory`, groups/systems, property/pset descriptions, wall connections (`IfcRelConnectsPathElements`), document links, material layer flags such as `IsVentilated`, and reference-typed attributes) is not compared. Every report notes this scope, and when file bytes differ with no compared change, the output states it explicitly. Geometry hashes use a 1 mm quantization tolerance and quantities are rounded in base SI. Duplicate `GlobalId`s and geometry fallback are surfaced as warnings.

---

### `git-merge` — Semantic Three-Way IFC Merge Driver

Three-way merge `.ifc` files semantically by `GlobalId` and content (`@ifc-lite/diff` + `@ifc-lite/merge`), isolating shared property/quantity sets via copy-on-write, renumbering merged STEP IDs sequentially (`#1..#N`), and running an independent post-merge verification pass before writing output.

```bash
# Run directly on three files
ifc-lite git-merge base.ifc ours.ifc theirs.ifc --out merged.ifc
ifc-lite git-merge base.ifc ours.ifc theirs.ifc --resolve ours --out merged.ifc

# Configure Git to invoke `ifc-lite git-merge` for `*.ifc` merges
git config merge.ifc.name "IFC semantic three-way merge driver"
git config merge.ifc.driver "ifc-lite git-merge %O %A %B %L %P"
# And add `*.ifc merge=ifc` to `.gitattributes` (alongside `*.ifc diff=ifc` if using `git-diff`)
```

- **Exit codes & working-tree safety**: follows Git's merge driver convention — `0` clean merge, `1` conflicts reported on stderr while keeping the working-tree IFC file valid and parseable (or without modifying the file when verification fails), `2` fatal input, schema, encoding, unit, or size/entity limit refusal without modifying `%A`. Fixed-arity Git driver calls (`%O %A %B %L %P`) are dispatched before global CLI flag parsing so tracked filenames resembling options (such as `--help` or `--out=x.ifc`) work safely.
- **Independent post-merge verification**: before writing output, `git-merge` independently checks entity presence, IFC class, positional attribute slots, property/quantity/predefined sets, spatial/feature/type/material/classification relations, `IfcRelNests` order, unindexed `IfcRel*` (grouped per anchor), relation `Name`/`Description`, styles/layers/material properties, georeferencing, representation contexts, loose records, and structural/referential integrity — failing closed without writing if any checked edit is unaccounted for or any reference is broken. STEP `#id` numbering, `GlobalId` on content-realigned entities (keeps `ours` and warns when `theirs` re-GUIDed an element), `OwnerHistory`, `HEADER` metadata, and formatting whitespace are intentionally excluded.
- **Carry-over & refusals**: colours, textures, layers, material properties, representation contexts, `IfcRelNests` child order, relationship `Name`/`Description` attributes, and predefined property sets (such as door linings) are merged along with the elements they describe. Changes that cannot be carried over safely (including models with duplicate identical representation contexts) are reported as conflicts. Zipped `.ifczip` archives and branches declaring different schemas, encodings, or project units are refused (exit `2`); STEP header metadata and `OwnerHistory` keep `ours`.
- **`--resolve ours` / `--resolve theirs` & known limits**: `--resolve ours` keeps your branch on conflicts and omits newly-added `theirs` elements whose parent storey/host was deleted in `ours` (naming each omitted addition in a warning). `--resolve theirs` deletes what `theirs` deleted while keeping elements unique to `ours` (naming them in a warning; an opening/projection added by `ours` to a deleted host is deleted with it while a door/window in that opening stays, and the warning names both). Warnings are always printed to stderr even when conflicts remain (exit `1`). **Known limits:** under `--resolve theirs`, (1) when `ours` deleted an element and `theirs` changed a group, document, or wall-connection relation that still names it, `--resolve theirs` keeps `ours`'s relation, reports the conflict, and exits `1` (resolve that relation by hand); and (2) when both branches delete walls and also modify the same group or document relation, the independent verifier can fail closed (exit `1`, writing nothing so zero data is lost) rather than completing automatically.

---

### `rekey` — Carry a Table Across a Revision

Rewrite a CSV or JSON table keyed on one revision's element keys to the next revision, through a lineage `diff --lineage-out` (or the viewer) wrote.

```bash
# Split rows are copied to every piece; rows with nowhere to go are set aside.
ifc-lite rekey costs.csv --lineage lineage.json --key-column GlobalId --out costs-v2.csv --orphans orphans.csv

# Follow the largest volume share instead, on a JSON array of objects.
ifc-lite rekey rows.json --lineage lineage.json --key-column id --policy largest-share --out rows-v2.json
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--lineage <file>` | The lineage sidecar (required) |
| `--out <file>` | Where to write the rekeyed table (required) |
| `--key-column <name>` | The column holding the old key (default `GlobalId`) |
| `--policy <p>` | `copy-to-all` (default), `largest-share`, or `orphan-on-split` |
| `--orphans <file>` | Where rows with nowhere to go are written (default `<out>.orphans.<ext>` when there are any) |
| `--json` | JSON summary |

A row whose key the lineage does not mention keeps its key unless the lineage's `deleted` list names it. The output gains `lineage_relation` and `lineage_from` columns. Orphans are never dropped. See [Stable Element Identity](stable-identity.md#step-3-carry-external-data-across-a-split).

---

### `validate` — Structural & EXPRESS Schema Validation

Check an IFC file for structural issues, and optionally run compiled EXPRESS schema checks with `--express`.

```bash
ifc-lite validate model.ifc
ifc-lite validate model.ifc --json
ifc-lite validate model.ifc --express
ifc-lite validate model.ifc --express --json
ifc-lite validate model.ifc --verified --rattle-bin ./dist --json
ifc-lite validate model.ifc --verified --rattle-bin ./dist --rattle-verify-sums ./dist/SHA256SUMS --json
ifc-lite validate model.ifc --verified --rattle-docker my-rattle-image --json
```

Checks:

- Required entities (IfcProject, IfcSite, IfcBuilding)
- Single IfcProject presence
- Building storeys existence
- GlobalId uniqueness — across every `IfcRoot` subtype the file holds, read from the inheritance chain of every schema ifc-lite bundles (IFC2X3, IFC4 and IFC4X3). Classes only one schema declares (`IfcScheduleTimeControl`, `IfcSpaceProgram`, `IfcServiceLife` in IFC2X3; `IfcCourse`, `IfcBorehole` in IFC4X3) are checked like any other. Entities that are not `IfcRoot` subtypes — materials, surface styles, classifications — are deliberately left out, because they carry a name where an `IfcRoot` carries a GlobalId and two same-named materials are not a duplicate
- Named elements
- Reference integrity (every `#N` attribute reference must point at an entity that exists in the file; each dangling reference is reported with the referencing entity, attribute slot, and missing target — detailed up to the first 50, after which a single rollup issue reports the count of remaining dangling references)
- Physical vs structural analysis model, as warnings that name each entity by express id and `GlobalId`:
  - `structural-unlinked-element`: a beam, column, member, slab, wall, footing or pile that is load bearing and has no structural member or connection assigned. Runs only when the file has an analytical model. Detailed up to the first 50, after which a single rollup issue reports the remaining count and the total. `Pset_*Common.LoadBearing` is read from the occurrence, else its type. An element where that value is missing or not a boolean (IfcLogical UNKNOWN) counts as load bearing; `LoadBearing = false` is never reported.
  - `structural-unlinked-item`: a structural member or connection with no physical element assigned. Members and connections are each checked only when the file links at least one of that kind.
  - `structural-class-mismatch`: a curve member assigned to a slab or wall, or a surface member assigned to a beam, column or member (`target` names the physical element).
  - `structural-unconnected-member`: a structural member with no `IfcRelConnectsStructuralMember`. Checked only when the file connects at least one member.
  - `structural-axis-drift`: a curve member whose end lies more than 0.05 m off the axis of the physical element it is assigned to (`target`, with `distance` in metres).
  - `structural-stale-item`: a derived curve member whose physical element's line moved more than 1 mm since derivation (`target`, `distance`).
  - `structural-unchecked-member`: a linked curve member the axis-drift or movement rule did not compare, with the reason per rule: its edge could not be read, its derivation record is absent or unreadable, its element has no readable axis, the axis data cannot produce a usable measurement, the recorded element is no longer linked, or a linked element has no readable GlobalId. One `info` summary issue first (`Movement or axis drift was not checked on N of M linked curve member(s)`), then one issue per member, detailed up to the first 50, after which a single rollup issue reports the remaining count and the total. A member whose only gap is an absent derivation record is `info`; the rest are warnings. Without this, no `structural-axis-drift` or `structural-stale-item` finding does not mean those members were checked.

With `--express`, `validate` lazily loads `@ifc-lite/validate` and additionally runs compiled buildingSMART EXPRESS schema checks against the parsed model using its bundled schema tables (`IFC2X3` from IFC2X3 TC1, `IFC4_ADD2_TC1` from IFC4 ADD2 TC1, and the bundled development snapshot `IFC4X3_DEV_923b0514` for `IFC4X3` including `IFC4X3_ADD2`):

- Entity and defined-type `WHERE` rules (for example `IfcDirection.MagnitudeGreaterZero`), `UNIQUE` rules, `INVERSE` cardinalities, and global `RULE`s
- Duplicate STEP instance IDs (`duplicate-id`), unknown or abstract entities, attribute counts, required attributes, value types, aggregate bounds, derived markers, `GlobalId` format, and malformed DATA statements alongside at least one parseable record (`record-syntax`)
- ISO 10303-21 `HEADER` checks (`FILE_DESCRIPTION`, `FILE_NAME`, `FILE_SCHEMA`)

Inputs still pass the CLI STEP envelope and record pre-parse (`validateStepInput` / `assertParsedEntities`) before EXPRESS checks run, so unreadable, non-STEP, truncated, `DATA`-less, or completely unparseable files exit `2` with an error on stderr rather than emitting `record-syntax` findings.

Without `--express`, `@ifc-lite/validate` is not imported or run, keeping the default structural check lightweight.

With and without `--express`, two kinds of files get `NOT EVALUATED` and exit code `2`, because a result could come from an incomplete reading:

- **Characters that the checks do not support yet.** The answer holds one entry that names the reason and the way out, no other finding, and no entity count (`entityCount` is `null` in `--json`). Without `--express` its rule is `file-not-evaluated`. This says nothing about the quality of the file.
- **Records that were not read**, for example because a `;` is missing. Each of these messages appears as a `records-not-read` error, next to what the checks found in the rest of the file. When `--express` finds an error in such a file, the answer stays `INVALID` with exit code `1`.

Under `--express`, the original declared `FILE_SCHEMA` identifier is preserved in `schema` (and `express.schemaIdentifiers`), rather than replaced by a parser fallback. The `--json` output adds an `express` object carrying `status` (`valid`, `invalid`, `unsupported`, `not-evaluated`, or `error`), `valid`, `schema` (the bundled EXPRESS table name, `'unsupported'`, or `null` on runtime error), `schemaIdentifiers`, optional `schemaNote`, complete `findings` and `notEvaluated` arrays, `stats`, and optional `error`. Top-level `issues` (and human-readable text output) surface up to 50 EXPRESS findings (prioritizing `evaluation_error` findings) and up to 50 unevaluated rules plus a rollup issue when more exist, keeping text output bounded and preventing duplicate bloat while `express.findings` and `express.notEvaluated` remain complete in `--json`.

With `--verified`, `validate` runs the Rattle programs on the same STEP bytes. “Verified” means that their checking libraries are proved against our own specifications, but the main programs around them are not. IFC-Lite does not include them. They need Linux on x86-64 with AVX2: download and unpack the [v0.3.0 release](https://github.com/LTplus-AG/ifc-rattle/releases/tag/v0.3.0) and pass the folder with `--rattle-bin` or `IFC_LITE_RATTLE_BIN`. Without either, the CLI looks in `~/.cache/ifc-lite/rattle-bin`. To use a container instead, build an image from `docker/rattle/Dockerfile` using the release pinned in `docker/rattle/rattle-ifc-linux-x86_64.tar.gz.sha256`, and pass it with `--rattle-docker <image>` or `IFC_LITE_RATTLE_DOCKER`. The CLI copies the programs and the rule tables out of the image and hashes them, then runs each program from the same image id with `docker run --rm -i --network=none --read-only --platform=linux/amd64 --entrypoint=`. Pass `--rattle-verify-sums <SHA256SUMS>` to verify every program and rule table, in the folder or in the image, against a pinned `SHA256SUMS` manifest before any program starts. Up to CLI 0.60 the flag did not check the programs of an image, although the report named the hashes of the manifest. If the engine is missing the command exits `2`; `--fallback` runs the `--express` checks instead and marks the result as not verified (checksum or runtime errors are never hidden by `--fallback`).

| Verified check | IFC4, IFC4X3 | IFC2X3 |
|---|---|---|
| STEP syntax, instance ids and references | yes | yes |
| Contents of STEP strings in the DATA section, such as escapes | with `ifc-schema-check` (or `ifc-certify` from earlier releases) | with `ifc-schema-check` (or `ifc-certify`) and `--rattle-schema IFC2X3_TC1.exp` |
| Attribute count, abstract entities, mandatory and derived attributes, sign rules, `GlobalId` form | yes | with `--rattle-schema IFC2X3_TC1.exp` |
| `IfcShapeModel.WR11`, `INVERSE` and `UNIQUE` rules | yes | no |
| Entity `WHERE` rules with a compiled program (651 of 652 in IFC4, 752 of 752 in IFC4X3) | with `ifc-where` and its bundle | no |
| Attribute types: reference targets, scalars, enumerations, `SELECT` values, aggregates | with `ifc-type` and its bundle | no |
| `IfcSingleProjectInstance` | yes | yes |
| `IfcLocalPlacement` chains, composed exactly | yes | yes |

The verified programs do not check everything. They leave out several `WHERE` rules of defined types (such as `IfcCompoundPlaneAngleMeasure`), the global rules other than `IfcSingleProjectInstance`, and the `FILE_DESCRIPTION` and `FILE_NAME` attributes of the header. The report lists what is left out for your file after `Not covered`. The ordinary TypeScript checker of `--express` checks those rules. **It is not proved**, so its answer never counts as a verified error:

- It finds a rule broken, cannot decide it, or fails on it: that rule is open, and a file without a confirmed error gives exit code `2`.
- It finds nothing: the file can give `0`. The text then says `VALID (not everything proved)`, and the `Not proved` line says what this checker did.
- It cannot replace a missing verified check. An IFC2X3 file stays open even when this checker finds nothing.

With `--verified`, a file is valid only when every check and every rule that applies to it gave an answer:

1. A confirmed error gives exit code `1`: a finding of the verified programs, a structural error, or a finding of `--express` when that flag is given too. This also holds when other checks stayed open.
2. Without a confirmed error, a check that is missing, incomplete or without an answer gives exit code `2`. The text says `not fully checked` and names each open check and rule in a `verified-not-evaluated` line, for example a rule whose result is UNKNOWN, a rule that only the ordinary checker finds broken, a program or rule table that is not in the folder, or a number that STEP does not allow. A file with characters that the check does not support yet stays open as a whole, and no program starts (v0.3.0 programs also refuse such inputs directly with exit status `65` and `NOT SUPPORTED`; the refusal logic is proved, while the 21 call sites in the programs are tested, not proved. Earlier `v0.1.0`/`v0.2.0` programs do not have this exit-65 check and should only be run through `ifc-lite validate --verified`). A malformed string in the DATA section is a confirmed error (`string-syntax`). A string there whose only fault is a line break, a tab or another control character is an open check (`STEP strings`). The verified programs do not read the strings in the file header. Ordinary code reads them, so a malformed string there is an open check (`STEP header strings`) and not an error. The same check stays open when that code does not find the end of the header.
3. Only a file without an error whose checks all gave an answer gives exit code `0`.

A character outside ASCII can stand in a string directly, in UTF-8, or as an escape such as `\X2\00E9\X0\` for `é`. An escape is accepted in every file. A direct character alone is not reported as an error. A string in the DATA section that is also malformed in another way still is. In the file header, the result depends on the level in `FILE_DESCRIPTION`, such as `2;1`:

| Direct UTF-8 character | `2;1`, `3;1`, or a missing or unknown level | `4;1`, `4;2`, `4;3` |
|---|---|---|
| In the DATA section | open check `STEP strings`, with the first character and how to write it as an escape | the same |
| In the file header | a `Note` line (`verified.headerNote`); the file can still be valid | accepted |

**IFC2X3 files never give `0` with `--verified` today**, because `--verified` does not cover all of its `INVERSE`, `UNIQUE` and `WHERE` rules and attribute types. A CI job that requires `0` therefore fails for every IFC2X3 file. Two ways to handle that:

- Use `--express` instead. It covers these rules for IFC2X3 and can give `0`, but it is not verified.
- Keep `--verified`, let the job fail on `1`, and look at `2` before you accept it. The code `2` also stands for a run that failed or never started. With `--json`, accept it only when `status` is `not-evaluated`, `verified.status` is `not-evaluated`, and `verified.notEvaluated` lists nothing but the checks in the last column of the table above. An entry whose `owner` is `@ifc-lite/validate` is a rule that the ordinary checker finds broken or cannot decide.

The JSON says the same as the exit code: `valid` is `true` only with `0`, and `status` is `valid`, `invalid` or `not-evaluated` for `0`, `1` and `2`. `verified.status` leaves the structural checks out, so it can be `not-evaluated` while a structural error makes the file `invalid`. When the programs are missing and `--fallback` is not set, there is no JSON, only an error on stderr.

A script should accept a file only when the exit code is `0`:

```bash
if ifc-lite validate model.ifc --verified --json > result.json; then
  echo "accepted"
fi
```

**`valid: true` does not mean that everything was proved.** `verified.attestation.notCovered` lists what the verified programs did not check. For the rules in it, only the ordinary checker found nothing. It also covers the 255 characters of `IfcLabel` and `IfcIdentifier`, and equal texts with different spelling in a list that allows no repeats. Two rules of the STEP format are checked by neither: capital letters, and at most 32,769 bytes for one text. With `--fallback`, `valid` can even be `true` although no verified program ran.

`--fallback` is not a verified run. If the programs are missing, it runs the `--express` checks and gives their exit codes, so `0` is possible. The first line then says `VALID (not verified)` or `INVALID (not verified)`. The JSON has no `status`, `verified.valid` is `false`, `verified.status` is `unavailable` and `verified.fallback` is `express`. A job that needs a verified result must not use this flag.

The `--json` output adds a `verified` object with `status`, `findings`, `notEvaluated` and an `attestation`: the SHA-256 of the checked bytes and of each program, the state of each check, row counts, placement totals and `notCovered`, what this engine does not check. `verified.ordinary` says what the ordinary checker did for those rules: `status` (`complete`, `not-run` or `failed`), the rule `families` it has a check for, `evaluations` and the number of `open` entries. It runs inside Node and needs memory for large files; when that is not enough, its part stays open and the message says how to raise the limit. Rattle findings in `issues` have `source: "rattle"` and a `span` of byte offsets into the checked file. The proofs cover the libraries that interpret and check the file, against our own written specifications. They do not cover the main programs around them, which read the input, call the libraries, and write the report and the exit code. Some also contain tables of schema rules, which a script generated from the schema. For complex `WHERE` rules, the proof does not show that the compiled rule means what the schema says; that is only tested. Starting the programs and naming their numbered rules is ordinary TypeScript.

The bundles (`ifc4.wherebin`, `ifc4.where.json`, `ifc4.typebin` and their `ifc4x3` counterparts) belong in the same directory as the programs. If one is missing, the other checks still run, `attestation.checks` marks `entity-where` or `attribute-type` as `not-installed`, and a file without an error gives exit code `2`.

Exit codes:

- `0` — valid (all requested checks passed; under `--express`, the schema was supported and all rules evaluated cleanly; under `--verified`, every verified check that applies gave an answer and the ordinary checker found nothing broken in the rest)
- `1` — invalid (structural errors, findings of the verified programs under `--verified`, and/or EXPRESS findings under `--express`) or CLI usage error
- `2` — the file was not read completely (see above); under `--express`, validation could not run or evaluate completely (unreadable/non-STEP/truncated/unparseable input, unsupported or missing `FILE_SCHEMA`, unevaluated rules or `evaluation_error` findings, or a runtime validator error); under `--verified`, no confirmed error, but the programs are missing without `--fallback`, fail, or leave a check or rule without an answer, or the ordinary checker finds a rule broken or cannot decide it

**Flags:**

| Flag | Description |
|------|-------------|
| `--express` | Also run EXPRESS schema validation via `@ifc-lite/validate` |
| `--verified` | Also run the Rattle engine, whose checking libraries are proved (a separate download for Linux x86-64 with AVX2) |
| `--rattle-bin <dir>` | Directory with the verified Linux x64 programs |
| `--rattle-docker <image>` | Run the verified programs from an image that you built yourself, in an isolated container (`--network=none --read-only --platform=linux/amd64`) |
| `--rattle-verify-sums <file>` | Pin and verify Rattle binaries and bundles against a `SHA256SUMS` manifest before executing |
| `--rattle-schema <file.exp>` | EXPRESS schema for the field checks; IFC2X3 needs `IFC2X3_TC1.exp`, which is also found when it lies beside the programs |
| `--fallback` | Run the `--express` checks when the verified programs are missing; the result is marked as not verified |
| `--json` | Full report as JSON |

With `--verified`, the rule name `field-ledger` in a finding marks a confirmed error in an attribute value for which the CLI knows no EXPRESS rule name. The message says what is wrong.

---

### `verify-receipt` - Verify a Signed Receipt

Check that a receipt from [certify.ifclite.dev](https://certify.ifclite.dev) is genuine and belongs to your file:

```bash
ifc-lite verify-receipt model.receipt.json model.ifc
ifc-lite verify-receipt model.receipt.json model.ifc --json
ifc-lite verify-receipt model.receipt.json model.ifc --pubkey ifc-certify-keys.json
```

The command hashes the file on your computer and sends nothing. Without `--pubkey` it downloads the public keys, and only from `certify.ifclite.dev` or `certify.ifclite.com`. With `--pubkey` it works offline and accepts any issuer whose key you pass. The value is a file or a key: PEM, JWK, a key set or base64url.

| Exit code | Meaning |
|---|---|
| `0` | The receipt is genuine and is about this exact file |
| `1` | The receipt was changed, has another signer, or is about another file |
| `2` | No answer: a file cannot be read, the keys cannot be loaded, or the command is wrong |

Exit code `0` does not mean that the model passed. Read the verdict in the output: `pass`, `fail`, `incomplete` or `unsupported`.

### `bsdd` — buildingSMART Data Dictionary

Query the bSDD API for IFC class information, property sets, and search.

```bash
# Get class info
ifc-lite bsdd class IfcWall

# Search for classes
ifc-lite bsdd search "concrete wall"

# List standard property sets
ifc-lite bsdd psets IfcWall

# List standard quantity sets
ifc-lite bsdd qsets IfcSlab
```

**Subcommands:**

| Subcommand | Description |
|------------|-------------|
| `class <IfcType>` | Get class info (definition, related types, properties) |
| `search <query>` | Search bSDD for classes by keyword |
| `psets <IfcType>` | List standard property sets and their properties |
| `qsets <IfcType>` | List standard quantity sets |

---

### `ext` — Extension Toolkit

Author, validate, sign, and run tests against IFClite extensions. The `ext` subcommands are the hand-authoring side of the [Extensions](extensions.md) feature.

```bash
# Scaffold a starter bundle
ifc-lite ext init my-tool
ifc-lite ext init my-tool --id com.example.my-tool --name "My Tool"

# Validate a bundle directory or manifest.json
ifc-lite ext validate ./my-tool
ifc-lite ext validate ./my-tool --json

# Pack a directory into a .iflx
ifc-lite ext pack ./my-tool --out my-tool.iflx

# Run manifest.tests against a bundle
ifc-lite ext test ./my-tool
ifc-lite ext test ./my-tool --bail --json

# Generate an Ed25519 keypair for signing
ifc-lite ext keygen --out ~/.config/ifclite/key --label "Alice"

# Sign a bundle (or pack + sign in one step)
ifc-lite ext sign ./my-tool --key ~/.config/ifclite/key.private.iflk --out my-tool.iflx
ifc-lite ext pack ./my-tool --sign --key ~/.config/ifclite/key.private.iflk --out my-tool.iflx

# Verify a .iflx (with optional public-key fingerprint check)
ifc-lite ext verify my-tool.iflx
ifc-lite ext verify my-tool.iflx --key ~/.config/ifclite/key.public.iflk --json
```

**Subcommands:**

| Subcommand | Purpose |
|------------|---------|
| `init <dir>` | Scaffold a minimal valid bundle (manifest, README, one command). |
| `validate <path>` | Validate a manifest or a bundle directory. |
| `pack <dir>` | Pack a directory into a `.iflx`, optionally signed. |
| `test <dir>` | Run `manifest.tests` against an in-process sandbox. Exits non-zero on any failure. |
| `keygen` | Generate an Ed25519 keypair and write `<prefix>.public.iflk` + `<prefix>.private.iflk` (private file is `0600`). |
| `sign <bundle>` | Sign a directory or unsigned `.iflx`. |
| `verify <bundle>` | Inspect a `.iflx` and verify its embedded signature if signed. Successful text output shows `id@version`, signing status and, for a signed bundle, its fingerprint and signing time. With `--key`, require a signed bundle and the expected public key fingerprint. |
| `capabilities` | List every capability in the catalogue with its risk tier and description. |

**Common flags:**

| Flag | Description |
|------|-------------|
| `--json` | Machine-readable output (validate / test / verify / capabilities) |
| `--bail` | Stop on first test failure (`ext test`) |
| `--out <file>` | Output path (pack / sign); key-file prefix for keygen |
| `--key <file>` | Private key for `sign` or `pack`; passing it to `pack` enables signing. Public key for `verify`. |
| `--id <id>` | Override the manifest id during `ext init` |
| `--name <name>` | Override the manifest name during `ext init` |
| `--label <name>` | Label stored in the keypair (`ext keygen`) |

The full design lives in [Authoring Extensions](extension-authoring.md). For the security model — capability grammar, sandbox limits, signing semantics — see [the threat-model RFC](../architecture/ai-customization/02-security.md).

---

### `layer` — Layered Change Tracking

Publish content-addressed layers with provenance manifests over a local layer store (`.ifc-lite/` of the cwd, override with `--store <dir>`), diff composed states, merge candidates into refs, and derive log/bake/revert/rebase from the same state-based op model.

```bash
ifc-lite layer create --base main --intent "Relocate fire doors"
ifc-lite layer publish delta.ifcx --base main --intent "Relocate fire doors" --check requirements.ids=report.json
ifc-lite layer diff main --against candidate-layer-id --json
ifc-lite layer merge candidate-layer-id --into main --preview
ifc-lite layer log main --json
```

**Subcommands:**

| Subcommand | Purpose |
|------------|---------|
| `publish <delta.ifcx>` | Publish a delta as a content-addressed layer. `--base <ref\|->`, `--intent "<text>"`, `--scope <claim>` (repeatable), `--check <spec.ids>=<report.json>` (repeatable), `--principal <id>`, `--kind human\|agent\|hybrid`, `--strict-scope`, `--json` |
| `create` | Record a draft descriptor (`.ifc-lite/draft.json`). `--base <ref>`, `--intent "<text>"`, `--scope <claim>` |
| `status` | Show the draft and whether its base ref moved |
| `diff <side>` | Diff composed states; a side is a ref, layer id, or `.ifcx` file. `--against <side>`, `--components`, `--json` |
| `merge <layer-id>` | Merge a candidate into a ref (fast-forward or three-way plan). `--into <ref>`, `--preview`, `--resolve ours\|theirs`, `--waive <spec> --reason "<text>"`, `--approved-by <principal>`, `--allow-unrelated`, `--json` |
| `push <ref\|layer-id>` | Upload a ref's stack (or one layer) plus its check evidence to a layer registry. `--registry <url>`, `--token <bearer>` (falls back to `IFC_LITE_REGISTRY_TOKEN`), `--set-ref`, `--json`. A refused ref policy exits 3 |
| `log <ref>` | Provenance log, newest first. `--json` |
| `bake <ref> -o <out>` | Materialize a tombstone-free flat document (`--out` works as well as `-o`) |
| `revert <layer-id>` | Publish an inverse layer and append it to a ref. `--in <ref>`, `--resolve ours\|theirs`, `--json` |
| `rebase <layer-id>` | Re-plan a candidate onto a ref's current stack and publish the rebased layer. `--onto <ref>`, `--json` |

All subcommands honour `--store <dir>` (default `<cwd>/.ifc-lite`). Exit codes:
0 clean, 2 conflicts, 3 policy failure, 4 scope violation (with `--strict-scope`),
5 unrelated merge base (override with `--allow-unrelated`), and 1 generic errors.

On a local ref protected by `--require-human-approval`, merges of agent-authored
layers and layers with an unreadable author kind or a missing or blank author
principal require `--approved-by <principal>`.

---

### `ref` — Manage Named Refs

Manage named refs (branch-like pointers onto a layer stack) in the layer store.

```bash
ifc-lite ref list --json
ifc-lite ref create feature-x --from main
ifc-lite ref protect main --require-check requirements.ids --require-human-approval
```

**Subcommands:**

| Subcommand | Purpose |
|------------|---------|
| `list` | List refs with layer counts and stack hashes. `--json`, `--store <dir>` |
| `create <name>` | Create a ref, optionally copying another ref's layer stack (`--from <ref>`) |
| `move <name>` | Point a ref at another ref's stack or at a comma-separated list of layer ids (`--to <target>`) |
| `protect <name>` | Set merge policy on a ref. `--require-check <spec>` (repeatable), `--require-human-approval` |

All subcommands honour `--store <dir>` (default `<cwd>/.ifc-lite`).

---

### `eval` — Evaluate Expressions

Evaluate JavaScript expressions against the BIM SDK. The `bim` object provides the full `@ifc-lite/sdk` API.

```bash
# Count walls
ifc-lite eval model.ifc "bim.query().byType('IfcWall').count()"

# List storey names
ifc-lite eval model.ifc "bim.storeys().map(s => s.name)"

# Get properties of a specific entity
ifc-lite eval model.ifc "bim.properties({modelId: bim.model.activeId(), expressId:42})"

# Evaluate an IfcCostItem; amounts are decimal strings
ifc-lite eval tests/models/cost/buildingsmart-cost-composition.ifc "bim.cost.evaluateItem({modelId: bim.model.activeId(), expressId:42})" --json

# Complex query
ifc-lite eval model.ifc "bim.query().byType('IfcDoor').toArray().filter(d => d.name.includes('Fire'))"
```

Read the active id with `bim.model.activeId()` and stop if it is `null`. The CLI also accepts `'default'` for a single loaded file; that alias is not a model id in `openModel` or a federation.

| Flag | Description |
|------|-------------|
| `--type <T[,T]>` | Evaluate the expression once per entity of these types, with `ref` bound to each (`"bim.quantity(ref, 'GrossSideArea')" --type IfcWall`) |
| `--limit <N>` | With `--type`, stop after N entities |
| `--viewer <port>` | Forward `bim.viewer.*` calls to a running viewer (`ifc-lite view`) |
| `--json` | Machine-readable output |

Cost reads include pending edits by default; pass `{ includeMutations: false }`
to read the cost data as the file on disk states it.

!!! tip "Power Move for LLMs"
    The `eval` command is the most flexible tool. LLMs can write arbitrary SDK code and execute it without needing dedicated subcommands. Use `ifc-lite schema` to discover script methods and usage hints. Check namespace signatures against the direct SDK before using them in `eval`.

---

### `ask` - Natural Language Queries

Answer common BIM questions in plain language. A recipe engine maps question patterns to SDK operations; no external AI service is involved.

```bash
ifc-lite ask model.ifc "how many walls?"
ifc-lite ask model.ifc "what is the window-wall ratio?" --json
ifc-lite ask model.ifc "list materials" --explain
```

**Flags:**

| Flag | Description |
|------|-------------|
| `--json` | Machine-readable output |
| `--explain` | Show which recipe matched and how the answer was computed |

---

### `run` — Execute Scripts

Run JavaScript files with the full `bim` SDK available.

```bash
ifc-lite run analysis.js model.ifc
ifc-lite run analysis.js model.ifc --viewer 3456   # stream bim.viewer.* calls to a running viewer
```

**Example script (`analysis.js`):**

```javascript
const walls = bim.query().byType('IfcWall').toArray();
console.log(`Found ${walls.length} walls`);

for (const wall of walls) {
  const isExternal = bim.property(wall.ref, 'Pset_WallCommon', 'IsExternal');
  console.log(`  ${wall.name}: external=${isExternal ?? 'unknown'}`);
}

const storeys = bim.storeys();
console.log(`\n${storeys.length} storeys:`);
for (const s of storeys) {
  const elements = bim.contains(s.ref);
  console.log(`  ${s.name}: ${elements.length} elements`);
}
```

---

### `schema` — API Schema

`ifc-lite schema` lists discoverable methods and usage hints, including `useWhen` and `taskTags` where available. The root and query builder reflect the direct SDK. Check other namespaces against the SDK before using them in `eval` or `run`.

```bash
ifc-lite schema              # Full schema with params and return types
ifc-lite schema --compact    # Minimal: names and descriptions only
```

The full `ifc-lite schema` dump lists the root `bim` methods and 14 entries for `model`, `query`, `viewer`, `mutate`, `store`, `lens`, `create`, `files`, `schedule`, `structural`, `cost`, `clash`, `ids` and `export`. It includes parameters, return types and usage hints where available. The root and `bim.query().byType('IfcWall').toArray()` reflect the direct SDK. Other entries use sandbox signatures. Check the SDK before using them in `eval` or `run`. For IDS XML use `await bim.ids.validateModel(xml)` there and `await bim.ids.validate(xml)` in the sandbox. The dump omits sandbox-only `ui`, `network` and `semantic`. If the full schema cannot load, the CLI warns, prints a reduced schema and exits with code 1.

---

### `mcp` - MCP Server

Start a Model Context Protocol server bound to one or more IFC files, so MCP-capable agents (Claude Code, Cursor, etc.) can query and edit the models through tools.

```bash
ifc-lite mcp model.ifc
ifc-lite mcp model.ifc --read-only
ifc-lite mcp arch.ifc struct.ifc
ifc-lite mcp --transport http --port 8765 --token abc
ifc-lite mcp model.ifc --viewer          # also start the 3D viewer
ifc-lite mcp install --client claude-desktop ./model.ifc   # add it to a client's config
```

!!! note "HTTP transport starts with an empty session"
    In `--transport http` mode every HTTP session gets its own empty model
    registry, and file arguments load nothing (the server warns and starts). Load a model into
    the session with the `model_load` tool, which needs only `read` scope, so
    it works under `--read-only` too. The default `stdio` transport preloads
    the files you pass.

**Flags:**

| Flag | Description |
|------|-------------|
| `--transport <t>` | `stdio` (default) or `http` |
| `--port <N>` | HTTP port (default 8765) |
| `--host <h>` | HTTP host (default 127.0.0.1; non-loopback requires `--token`, `--read-only-token` or `--insecure`) |
| `--token <bearer>` | HTTP bearer token (repeatable). Full scope, or the `--read-only` preset under `--read-only` |
| `--read-only-token <bearer>` | HTTP bearer token with the `--read-only` preset (repeatable) |
| `--insecure` | Allow non-loopback bind without a token (development only) |
| `--read-only` | Hide mutation tools. Loading and unloading models still works, and export and flow-checkpoint tools still write files under the allowed roots (`--allow`, or the working, temp and model directories without it) |
| `--bsdd <url>` | Override the bSDD endpoint |
| `--allow <path>` | Restrict file-system access (repeatable) |
| `--flow-grant <digest>=<capability>` | Grant one exact Flow `secret.read` or `network.fetch` request to one graph-and-input digest (repeatable). Compute the digest from the reviewed graph with `ifc-lite flow digest <graph.flow.json> [--input nodeId.param=value]...` (from `@ifc-lite/cli`, e.g. via `npx @ifc-lite/cli`), passing the same inputs the client sends; `--input` values parse as JSON, so a string that looks like a number needs quotes (`--input 'a.code="5"'`). Never copy the digest a client's `run_flow` refusal reports, since the client chose what it sent |
| `--bcf-grant <secret.read:NAME>` | Let `bcf_publication_check` read the `token_env` variable NAME from the environment (repeatable). The caller's `secret.read:NAME` is only a request; without this grant the tool refuses |
| `--viewer` | Auto-open the 3D viewer |
| `--viewer-port <N>` | Preferred viewer port (0 = auto) |
| `--open` | Auto-open the viewer and open the URL in the browser |
| `--allow-origin <origin>` | Let a browser origin make HTTP requests and read responses (repeatable) |
| `--bridge`, `--bridge-port`, `--bridge-viewer-url`, `--channel` | Serve the model open in a browser tab; see the [MCP guide](mcp.md#bridge-to-a-browser-tab) |

`ifc-lite mcp` and the standalone `ifc-lite-mcp` binary run the same code and take the same flags. Run `ifc-lite mcp --help` for the full list.

### `simplify` - Demesher

Selectively simplify element meshes and write a lighter IFC (geometry is
re-authored as `IfcTriangulatedFaceSet`; IFC2X3 input is upconverted to IFC4):

```bash
ifc-lite simplify model.ifc --out light.ifc --level 3
ifc-lite simplify model.ifc --out light.ifc --level 5 --ids 12,44,107 --json
```

| Option | Description |
|--------|-------------|
| `--out <file>` | Output IFC path (required) |
| `--level <1..5>` | Aggressiveness: 1-4 = cavity removal + decimation (target 50/25/10/3 % of triangles), 5 = bounding-box collapse (default 1) |
| `--ids <a,b,...>` | Only simplify these express ids (default: all meshed elements) |
| `--json` | Machine-readable report |

What "lighter" means: the goal is TRIANGLE COUNT (viewer/render load), and
on tessellation-heavy elements the reduction is large. It is not guaranteed
per element: meshes below 32 triangles pass through levels 1-4 unchanged,
and level 5 always emits a 12-triangle box, which can exceed a smaller
input. File size usually drops on tessellation-heavy models (scans, CAD
imports), but small parametric models can GROW in bytes, since verbose
explicit tessellation replaces compact swept solids. Check the reported
`trianglesBefore`/`trianglesAfter` and output size for your workload.

### `param` - Catalogues for parametric definitions

For a complete example, see [Parametric products in IFCX](parametric-products.md).

`param import-etim` turns the products of an ETIM xChange V2.0 file into the rows of a data package
for a parametric definition ([ifcx-param](https://github.com/LTplus-AG/ifcx-param)). It has not been
tested on real manufacturer data, so check every row against the data sheet.

```bash
ifc-lite param import-etim catalogue.json \
  --definition reference/duct-valve.json --profile reference/profiles/duct-valve.json \
  --id example.com/air/valve --uri https://example.com/valve.json --namespace com.example \
  --definition-licence Apache-2.0 --licence LicenseRef-Example --output-grant ifcx-param-output-1.0 \
  --package-version 2026.1.0 --accept inlet --answers answers.json --out valve/
```

The definition gives the shape, and the profile says which ETIM feature fills which input. Both are in
the `reference` folder of ifcx-param for three classes, a vehicle charger (MC000481), a non-return
valve for a round duct (MC000092) and an expansion vessel (MC000037). `--out` receives the maker's
copy of the definition, the data package and `import-report.json`. Each file is replaced atomically.
If a later write fails, the error lists the files already written. Without `--out`, the report previews
the package and lists zero rows written. An explicit `--answers` file can still be updated.

| Option | Description |
|--------|-------------|
| `--definition <file>`, `--profile <file>` | The definition and the importer profile of its ETIM class (required) |
| `--package-version <v>` | Version of the data package (required) |
| `--licence <spdx>`, `--output-grant <id>` | Licence of the data package and the grant for evaluated output (required, no default: only the maker can give them) |
| `--id`, `--uri`, `--namespace`, `--definition-licence` | Make a copy of a reference definition for the maker: its id, where it will be published, the namespace of its property keys and its licence. Supply all four or use the maker's own definition without them |
| `--maker <name>` | The maker to import when the file has several |
| `--accept <id,...>` | Accept a reading that ETIM does not settle |
| `--answers <file>` | Remember accepted readings for each maker and class, and use those in the file |
| `--row-ids <file>` | JSON object of product number to row id, for numbers that give no id or the same one |
| `--split-by <input or feature>` | Write one package for each value of an input of the definition, or of an ETIM feature: `EF000040` of the product class, `EF000040@0` of port 0 of the modelling class |
| `--part <value=name,...>` | Name the part of a value, such as `EV000460=stainless-steel`. Repeatable |
| `--previous <file,...>` | The packages of the last release. A row that was in another part is refused |
| `--out <dir>` | Write the files there. Without it nothing is written but the file of `--answers` |
| `--json` | Print the report as JSON |

- **A row is written whole or not at all.** An unknown value code, a missing size, a second product with
  the same number or a failing check of the definition refuses the row. The report lists what was
  refused, changed or left out, with the place in the file. It reserves one of the 1,000 notes per product
  for a successor. A product that needs more than 999 other notes is refused. Other products can still
  be written. If the report cannot list all changes to the products to be written, the import stops
  before writing and identifies the product that exceeded the overall budget of 500,000 notes.
- **The file has to fit the schema.** A member that ETIM xChange V2.0 does not know refuses the product
  it is in, or the whole file when it is outside a product.
- **One classification of the class.** A product that is classified twice in it is refused, also when both
  say the same. Its other classifications are in the report and are not read.
- **One package holds up to 10,000 rows and 4 MiB**, about 5,000 to 8,000 products. `--split-by` parts a
  larger catalogue. With `--id example.com/air/valve --split-by diameter`, the valves of 180 mm are in the package
  `example.com/air/valve-catalog/180`, in the file `valve-catalog.180.json`. The value goes into the id as it
  is, which takes small letters, digits and `-`. Name the part of any other value, such as `455.5` or an ETIM value
  code, with `--part EV000460=stainless-steel`; without a name its rows are refused. Values with one name go into
  one package. A name may not be another value of the file, unless that one is named too (`11=11`). A part that is still too large stops the import, which never cuts by the number of rows.
- **A row keeps its part.** Planning files name the package of a row, so choose an input or a feature that never
  changes for a product, repeat the names of `--part`, which are under `split` in the report, and give the last
  release with `--previous`. A part with another name counts as another part. If a row has to move, keep it in the
  earlier package as discontinued, with the successor `<package id>#<row>`, and give that package with
  `--previous`. The import does not write the earlier row again. Its report lists every row and package of the last
  release that is not written, under `previous`, and you decide which products are discontinued.
- **Open questions.** ETIM does not say, for example, which end of a non-return valve is the inlet. The
  import refuses the rows and names the reading. Pass its id to `--accept` to confirm it.
- **A second import** for the same maker takes the maker's definition as `--definition`, without `--id`.
  A maker with another reading, such as port 2 as the inlet, changes the definition and the profile.

`param batch` writes the rows of a data package as products in an IFCX file. A split catalogue takes one run for
each of its packages. Each row gives a type and
one placed object with its geometry, side by side. The definition and the package are in the file, so it
needs nothing from outside.

```bash
ifc-lite param batch valve/valve.json --package valve/valve-catalog.json --out valves.ifcx
```

| Option | Description |
|--------|-------------|
| `--package <file>` | The data package of the definition (required) |
| `--rows <id,...>` | Write only these rows |
| `--out <file.ifcx>` | The file. Without it nothing is written |
| `--report <file>` | Write the report as JSON to a file |
| `--json` | Print the report as JSON |

A row that does not evaluate or cannot be meshed is refused and reported, and the others are written.
A package with a fault, such as a value outside its range, is refused whole, also when `--rows` names only
other rows. The report lists the checks that only warn for each row.

A file splits at 2 million points or 500,000,000 UTF-8 bytes including its final newline.
A single row must fit the byte limit. Each completed part replaces its destination atomically.
If a later write fails, the error lists the completed paths. More rows go on in `valves.part2.ifcx`, `valves.part3.ifcx` and so
on. Each file is complete, and the parts of one run stand beside each other when they are loaded together;
the files of two runs overlap. A material comes from the row or from the default of the definition. The
command supports definitions of ifcx-param 1.0 without nested products, slots, supplied meshes, lookup
packages, a context or inputs that each occurrence sets, and refuses any other by name.

Both commands refuse a definition or package with a `displayUnit` that does not fit its value, such as `kg` for a
length.

Both commands return `0` when every row was accepted, `1` when at least one was refused and `2`
for an input or output error.

### `gym` - Reset/Step/Reward Environment Loop

A prototype environment API for RL-style consumers: wrap a model, apply
data-mutation ops over stdin, and get each step scored against the same
schema/clash/ids checks that `validate`, `clash`, and `ids` run.

```bash
ifc-lite gym --model model.ifc --checks schema,clash
ifc-lite gym --model model.ifc --checks schema,clash,ids --ids rules.ids
ifc-lite gym --seed 42 --checks schema,clash   # generated episode (repo checkout only)
```

The protocol is newline-delimited JSON, one object per line in both
directions: `gym` opens with a `reset` line (observation + baseline reward
channels), the consumer sends `step` messages with ops
(`setProperty`/`setAttribute`/`deleteProperty`, mirroring `bim.mutate`'s
method names), and `gym` replies with a `reward` line per step. `reset`
reloads the pristine model, `close` exits. Malformed input yields a
structured `error` line, never a crash. The same model plus the same op
sequence produces byte-identical reward lines.

`--seed <n>` (plus optional `--family`, `--corrupt`/`--no-corrupt`/
`--corrupt-rate`) generates a deterministic world-gym episode in-process
instead of loading a file; mid-session `{"type":"reset","seed":8}` swaps to
a fresh generated episode. Episode generation dynamically imports
`tools/world-gym/` from a repo checkout; the published npm package prints a
clear error for `--seed` while `--model` keeps working. `--locale en|de|fr`
sets the language of IDS check messages in the reward lines (default `en`). See the
[`@ifc-lite/cli` README](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/cli#gym)
for the full protocol reference.

---

### `delivery` — Repeatable Delivery Check

Run a saved, versioned model-delivery check: structural validation (the same
rules `validate` runs), IDS validation (the same validator `ids` runs),
and/or `.rules.json` information-validation rule sets (the same engine
`check` runs) — any combination, against one or more models, in one
invocation — with a consolidated JSON report and an optional standalone
HTML report.

```bash
ifc-lite delivery recipe.json
ifc-lite delivery recipe.json --json
ifc-lite delivery recipe.json --json --html report.html
ifc-lite delivery recipe.json --out report.json --html report.html
```

The recipe is a small JSON file, versioned alongside the models it checks:

```json
{
  "models": ["model.ifc"],
  "structural": true,
  "ids": ["door-rules.ids"],
  "rules": ["fire-rating.rules.json"]
}
```

`models`, `ids` and `rules` paths resolve relative to the recipe file's own
directory, not the current working directory. A recipe must declare at
least one applicable check (`"structural": true` and/or a non-empty
`"ids"`/`"rules"` list) — a zero-check recipe is a fatal error rather than a
silent "pass".

Every check reports one of three outcomes, never folded together:

- **`pass`** — the check ran and found nothing to report.
- **`fail`** — the check ran and found a violation (a structural error, a
  failed IDS specification, or a `.rules.json` rule).
- **`error`** — the check could **not** be run: an unreadable/empty/corrupt
  model, a model with unsupported characters or skipped records, an unreadable
  or unparsable IDS/rules file, an IDS document
  declaring zero specifications, a rule set declaring zero rules, or a rule
  or IDS specification the engine itself could not evaluate. An unevaluable
  check is never counted as a pass, nor as a violation.

If the reader skips records or finds characters the checks do not support
yet, every declared check on that model reports `error`. This includes IDS
and rule sets even with `structural: false`.

The overall **verdict** is `pass` only when every declared check on every
declared model passed. An unreadable model, an empty IDS ruleset/rule set,
or any failed check all produce a `fail` verdict — a delivery check can
never report success on zero evidence.

Each recipe's `rules` file runs against ONE model at a time, mirroring the
`ids` loop — a rule federated across every model in the recipe (`targets`,
`unique` scope `'federation'`) is [`check`](#check-rule-set-validation)'s
job, not `delivery`'s.

The consolidated report records, per model, its declared path and a SHA-256
fingerprint of the bytes actually checked (or the load error, when
unreadable); per check, the model, check type, source (the IDS/rules file),
status, and the underlying `validate`/`ids`/`check` evidence
(issues / specification / rule counts). Given the same recipe and the same
bytes on disk, running `delivery` twice produces byte-identical `--json`
output.

A committed worked example — a passing model, a structurally-broken model,
an unreadable model, an IDS specification that fails, and a `.rules.json`
rule that passes — lives at
[`packages/cli/examples/delivery/`](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/cli/examples/delivery).

**Flags:**

| Flag | Description |
|------|-------------|
| `--json` | Print the consolidated report as JSON instead of a human-readable summary |
| `--out <file>` | Write the JSON report to a file instead of stdout |
| `--html <file>` | Additionally write a standalone HTML report to `<file>` |

### `check` — Rule-Set Validation

Run a `.rules.json` information-validation rule set — the SAME
`@ifc-lite/rules` engine the viewer's Data Validation panel runs (#5138 PR
7b) — against one or more already-parsed models, in one invocation. No
second evaluator: a rule set authored (or exported) in the viewer runs
identically from the terminal.

```bash
ifc-lite check model.ifc --rules fire-rating.rules.json
ifc-lite check arch.ifc struct.ifc --rules fire-rating.rules.json --format json
ifc-lite check model.ifc --rules fire-rating.rules.json --fail-on warning
```

Every model is loaded and parsed before any rule runs; `targets` /
`modelTagIds` in the rule set narrow which of the loaded models a given
rule applies to, and `unique`/`aggregate` requirements with scope
`'federation'` (the default) see every model passed on the command line as
one federation — the same semantics the viewer runs, unlike `delivery`'s
`rules` field, which checks one model at a time.

**Exit codes**, tri-state and never folded together:

| Exit | Meaning |
|------|---------|
| `0` | Every rule passed (or was not applicable). |
| `1` | At least one rule failed at a severity `--fail-on` counts. Default `--fail-on error`: `severity: "warning"` rules never fail the run by themselves; pass `--fail-on warning` to make them count too. |
| `2` | A model could not be read/parsed, or the engine itself could not evaluate a rule (e.g. a ReDoS-rejected regex) — this always wins over `1`, since an unevaluated rule is not pass/fail evidence. |

**Flags:**

| Flag | Description |
|------|-------------|
| `--rules <file>` | Path to the `.rules.json` rule set (required) |
| `--format json\|table` | `table` (default) prints one line per rule: status, applicable/passed/failed counts, set-check failures; `json` prints the full `ValidationReport` verbatim |
| `--fail-on error\|warning` | Which rule severities count toward exit code `1` (default `error`) |
---

### `flow` — Run a Node Graph Headlessly

Evaluate a `*.flow.json` node graph (see [Flow graphs](flow.md)) against a model with the same
`@ifc-lite/flow-nodes` library the viewer's editor uses. Viewer nodes (`viewer.colorize`, …)
run as no-ops headlessly and pass their entities through, so a graph that highlights failures in
the viewer runs unchanged in CI.

```bash
# Player-style inputs override node params; --out writes the model with the graph's mutations
ifc-lite flow run audit.flow.json model.ifc --input rating.value=REI90 --out audited.ifc --json

# The graph's inputs/outputs schema (what a Player form or a Hops-style caller needs)
ifc-lite flow describe audit.flow.json --json

# Document validation plus a per-node availability report for this host
ifc-lite flow validate audit.flow.json
```

**Subcommands:**

| Subcommand | Purpose |
|------------|---------|
| `run <graph> <file.ifc>` | Evaluate the graph. `--input <nodeId.param=value>` (repeatable; JSON values parse, others are strings), `--grant <capability>` (repeatable and required for each requested `secret.read` / `network.fetch` capability), `--out <file>` (IFC with the run's mutations applied), `--tracking <file>` / `--no-tracking` (element sets of tracked creation nodes; default `<graph>.tracking.json` beside the graph), `--json` |
| `describe <graph>` | Print declared inputs (with param defaults) and outputs (with value kind and access). `--json` |
| `digest <graph>` | Print the graph-and-input digest an MCP operator approves with `--flow-grant <digest>=<capability>`. Pass the same `--input` values the run will use. `--json` |
| `run ... --checkpoint <file>` | A graph with AI nodes pauses for review: the run saves a review checkpoint to `<file>`, prints the proposal and its digest, and exits **3**. A run that wrote to the model or opened a different model before pausing also needs `--out`; the resume must start from that file. `--ai-max-requests` / `--ai-max-output-tokens` set the run's AI root budget (default 12 requests, 24,000 output tokens) |
| `review <checkpoint> --approve <digest>` / `--reject` | Approve exactly the proposal that was shown (the digest must match) or decline it. Without a flag it prints the checkpoint. `--json` |
| `resume <graph> <file.ifc> --checkpoint <file>` | Claim an approved checkpoint once, check that the graph, `--input` values and model are the ones the pause recorded, restore every completed node without running it again (no AI request is sent for the reviewed proposal), and run what was paused. `--out`, `--next-checkpoint <file>` when the graph pauses again |
| `validate <graph>` | Validate the document's wiring against the node registry (unknown types, missing ports, type-incompatible edges, unconnected required inputs, `inputs`/`outputs` markers that name nothing) and report each node as `ok`, `noop`, `unavailable` or `unknown` on this host. `--grant <capability>` (repeatable) approves requested `secret.read` / `network.fetch` capabilities as for `run`. Exit 2 on any wiring problem, unrunnable node, malformed capability (`capabilityErrors`) or ungranted request (`ungranted`). `--json` |

Graph capabilities are requests. A CLI `run` or `resume` that requests
`secret.read:<NAME>` or `network.fetch:<host>` must receive matching explicit
`--grant` values on that invocation; model-only flows need no additional flag.

BCF API create-topic and create-comment nodes save a credential-free native publication intent
before sending. CLI stores its outbox at `IFCLITE_BCF_OUTBOX_DIR`, defaulting to
`~/.ifc-lite/bcf-outbox` when unset or empty. Keep this directory across process restarts. A lost response leaves
an unresolved intent; rerunning the same write refuses another send. Storage failures also
refuse the write. Payloads containing a resolved run secret are refused before persistence.

```bash
ifc-lite flow bcf list
# Large journals: repeat with the returned nextCursor, including empty progress pages.
ifc-lite flow bcf list --page-size 100 --after <nextCursor>
# Check only the intent's recorded target; permission and credentials are supplied afresh.
ifc-lite flow bcf check <entryId> --allow-host bcf.example.com --token-env BCF_TOKEN
# Only if this read sees the full collection in the original write access scope:
ifc-lite flow bcf check <entryId> --allow-host bcf.example.com --token-env BCF_TOKEN --confirm-full-read-access
# Review the checked candidates, then bind the actual server GUID explicitly.
ifc-lite flow bcf reconcile <entryId> --guid <checkedGuid>
# Only after a complete successful check found no server objects:
ifc-lite flow bcf confirm-absent <entryId>
```

The journal keeps every distinct receipt in immutable `v2/<hash-prefix>/<intent-digest>`
records. It allows 256 deliberate generations per identical intent, 16 active recovery checks
per immutable epoch, and 4096 distinct digests per each of 256 hash buckets. These limits
refuse new work before sending; existing receipts and the final checked settlement
remain readable. Records are bounded to 256 KiB. `list` returns an array when it fits
one bounded page; `--page-size` returns `{entries,nextCursor?}` pages, each limited
by row count, 5 MiB and bounded work. Listing is weakly consistent during writes.
Do not delete capacity slots or receipts to make room: use a separately selected
outbox only after accounting for prior unknown outcomes. An older flat journal is
refused explicitly; preserve it and recover with its original build first.

Recovery check epochs retain prior immutable files and locate the latest marker
with bounded exponential/binary probes over safe integer identities. Validation
reads the latest epoch and its embedded preceding proof; archived epoch bodies
are retained as evidence, without rereading their full history. An interrupted
check resumes the same reserved check ID with a fresh authorized read. A completed
unavailable check at an epoch boundary permits the next explicit check in a new
epoch, competing with settlement on the same exclusive transition. An empty new
epoch marker preserves the preceding proof. These operations never resend a create.

A sending owner is identified by machine, boot and process start, rather than PID
existence alone. A matching live owner blocks recovery. Foreign or unverifiable
owners require the operator to verify the sender stopped, then add
`--confirm-owner-stopped` to `check`; this assertion is persisted and never overrides
an observed live sender. No timeout steals ownership or authorizes an automatic retry.

A native process admits at most 64 concurrent or locally completed sends whose
outcome could not be saved. Completed durable receipts consume no local tracking
slot. At this bound new creates refuse before any effect; checked reconciliation
or confirmed absence releases the retained local completion. No completion
identity is evicted to make room. Reads synchronize the visible receipt or proof's
directory before acknowledging it; an unresolved directory-sync fault refuses
recovery and subsequent creates without discarding the existing record.

Known credentials must also be representable in the journal. A bearer matching fixed
metadata, such as `done`, is refused before any create request. Fixed schema keys such
as `id` and `intent` are protocol names and do not themselves block a clean write.
If a generated receipt value matches a credential after the server accepted a write,
success is refused and the recorded intent remains unresolved for manual checking.

These recovery commands print JSON. `--token-env` names an environment variable; it never
accepts a token value or file. `--allow-host` grants one explicit hostname. Reconciliation
requires a candidate from the stored check, persists the receipt across restart, and never
sends a create or retries automatically. Confirm the actual server object before choosing
a candidate. Checks retain trim-equivalent free text as manual candidates. Server
rewrites or omitted payload fields make unmatched objects unavailable, because
the create protocol has no stable client marker that proves they are unrelated.
Only a complete empty enumeration with `--confirm-full-read-access` can report absence. This check-only flag is an operator assertion that the authorized read sees the full target collection under the same access scope as the original write. A token alone cannot establish that scope, and a filtered anonymous or different-principal empty view cannot establish absence. Public anonymous checks remain supported, with the same explicit full-visibility assertion required for absence. The journal records only the proof marker, not credential or principal identity. Older markerless absence proofs remain readable but cannot release a write: perform a new asserted check. Without the assertion an empty check remains unavailable; matching candidates remain available for manual reconciliation. If the asserted complete check proves absence, `confirm-absent` explicitly releases
the intent for a later deliberate rerun; it sends nothing itself. An unavailable,
ambiguous or incomplete check cannot authorize that release. Changing the payload
is a new write, not reconciliation.

`run` exits 1 when any node failed; per-lane errors inside a lifted node do not fail the run
(the lane yields `null`) and are listed under `errors` in the summary. Secrets are resolved from
environment variables; a node that requires one the host lacks is reported as `unavailable`.

AI nodes (`ai.classify`, `ai.summarize`, `ai.extract`, `ai.propose`) run only when the environment names an
OpenAI-compatible provider: `IFC_LITE_AI_MODEL` and `IFC_LITE_AI_API_KEY` (and optionally
`IFC_LITE_AI_BASE_URL`, default OpenRouter). `IFC_LITE_AI_STRUCTURED_OUTPUT=true`
enables JSON Schema requests for a compatible upstream model; `false` disables
them. Only the exact `https://api.openai.com/v1` endpoint defaults to enabled;
other endpoints default to parser-only. These settings also apply to MCP.
Without the required model and key the graph is refused before the model is
opened. The key never appears in output or in a checkpoint.

```bash
ifc-lite flow run roles.flow.json model.ifc --checkpoint roles.checkpoint.json   # exit 3: paused for review
ifc-lite flow review roles.checkpoint.json                                       # print the proposal and its digest
ifc-lite flow review roles.checkpoint.json --approve <digest>
ifc-lite flow resume roles.flow.json model.ifc --checkpoint roles.checkpoint.json --out roles.ifc
```

All CLI/MCP writers sharing a checkpoint directory must be upgraded together:
checkpoint locks now use owner-tagged directories instead of exclusive files.
If saving a pause reports a legacy `.lock` file, an older writer left it.
Stop all writers, upgrade them together, and verify none remains active before
manually removing only that lock file and retrying. The CLI preserves the lock
and does not overwrite the checkpoint while ownership is unknown.

An unrecognized lock **directory** gets separate inspection guidance. Preserve
its entries and check the writer version; an unknown future owner format or an
unrelated file such as `.DS_Store` is not an ownerless legacy lock file.

A graph with a tracked creation node (`model.addElement`) re-run on its own output updates the
elements it made — same GlobalIds, changed geometry — and removes the ones whose lanes vanished:

```bash
ifc-lite flow run columns.flow.json model.ifc --out v1.ifc
ifc-lite flow run columns.flow.json v1.ifc --input column.height=4 --out v2.ifc
ifc-lite diff v1.ifc v2.ifc --by-entity --json   # 0 added, 0 removed
```

## Output Modes

Every command supports structured output:

| Mode | Flag | Use Case |
|------|------|----------|
| Table | *(default)* | Human-readable terminal output |
| JSON | `--json` | Machine-readable, pipe to `jq` |
| CSV | `--format csv` | Spreadsheet-compatible |

**Design principles:**

- **stdout** = data (JSON, CSV, tables)
- **stderr** = status messages, progress
- **Exit 0** = success, **Exit 1** = failure

## Pipe Examples

```bash
# Count walls across multiple files
for f in *.ifc; do
  count=$(ifc-lite query "$f" --type IfcWall --count)
  echo "$f: $count walls"
done

# Extract all door names as plain text
ifc-lite query model.ifc --type IfcDoor --json | jq -r '.[].name'

# Export walls to CSV, filter with standard tools
ifc-lite export model.ifc --format csv --type IfcWall | grep "External"

# Chain: create an element, then inspect it
ifc-lite create wall --out /tmp/w.ifc --height 3 --thickness 0.2
ifc-lite info /tmp/w.ifc --json

# Merge and validate
ifc-lite merge arch.ifc struct.ifc --out fed.ifc && ifc-lite validate fed.ifc

# Convert and diff
ifc-lite convert model.ifc --schema IFC4 --out v4.ifc
ifc-lite diff model.ifc v4.ifc --json

# Look up bSDD data for wall types
ifc-lite bsdd psets IfcWall --json | jq '.["Pset_WallCommon"]'
```

## Using with LLM Terminals

The CLI is designed to work seamlessly with AI coding assistants like Claude Code.

### Discovery

An LLM can discover CLI commands and script methods by running the following commands.

```bash
ifc-lite --help          # Overview of all commands
ifc-lite schema          # Discover script methods and usage hints (JSON)
```

### Recommended CLAUDE.md Entry

Add this to your project's `CLAUDE.md` to help Claude Code use ifc-lite:

```markdown
## IFC Analysis

Use `ifc-lite` CLI for BIM/IFC file operations:
- `ifc-lite doctor --json` - check CLI runtime, package versions, and WASM binary
- `ifc-lite info <file>` - model summary
- `ifc-lite stats <file>` - model KPIs and health check
- `ifc-lite lca <file> --json` - life cycle assessment (KBOB from lcadata.ch, default edition 2009-1-2022-v9.0; `--dataset <file>` offline)
- `ifc-lite query <file> --type <T> --json` - query entities (`--all` for full entity data, `--select` for selector syntax)
- `ifc-lite props <file> --id <N>` - single entity details
- `ifc-lite schedule <file> --preset <door|window|space|wall|material-takeoff>` - human-readable tabular schedules
- `ifc-lite export <file> --format csv --type <T>` - raw data and geometry exports (`csv`, `json`, `ifc`, `obj`, `gltf`, `glb`, `step`, `ifcx`, `usdz`, `radiance`, `3dm`, etc.)
- `ifc-lite lod <file> --level 0|1 --out <file>` - generate LOD0/LOD1 artifacts
- `ifc-lite create <type> --out <file>` - create IFC elements
- `ifc-lite mutate <file> --id <N> --set P=V --out <file>` - edit properties or attributes
- `ifc-lite storey <file> list|add|rename|edit|delete|constrain|copy` - author building storeys
- `ifc-lite georef show|set|update|remove|check|fix <file>` - read, write, check, and fix georeferencing
- `ifc-lite merge <files...> --out <file>` - merge IFC files
- `ifc-lite convert <file> --schema <VER> --out <file>` - convert schema (`IFC2X3`, `IFC4`, `IFC4X3`, `IFC5`)
- `ifc-lite diff <file1> <file2>` - compare IFC files
- `ifc-lite validate <file> [--express]` - check IFC structure (add `--express` for EXPRESS schema rules)
- `ifc-lite ids <file> <rules.ids>` - validate a model against IDS XML (`ids lint` / `ids audit` to check an IDS file while authoring)
- `ifc-lite check <file> --rules <file.rules.json>` - run a custom `.rules.json` rule set
- `ifc-lite bcf <create|list|add-comment>` - work with `.bcf` collaboration files
- `ifc-lite clash <file> --matrix --json` - clash detection (`--bcf clashes.bcf` or `--csv clashes.csv`)
- `ifc-lite extract-entities <file> --product <GUID> --out <file>` - isolate entities into a small IFC
- `ifc-lite bsdd class <IfcType>` - bSDD class info
- `ifc-lite flow run <graph.flow.json> [<file.ifc>]` - evaluate a node graph headlessly
- `ifc-lite oci push <oci://host/repo:tag> <file>` - publish an IFC file to an OCI registry
- `ifc-lite view <file> --port <N>` - launch 3D viewer with REST API
- `ifc-lite analyze <file> --viewer <port> --type <T>` - visual analysis overlay
- `ifc-lite eval <file> "<expr>"` - evaluate SDK expressions
- `ifc-lite ask <file> "<question>"` - natural language queries
- `ifc-lite schema` - discover script methods and usage hints
- `ifc-lite mcp [files…]` - start an MCP server (`ifc-lite mcp install --client <client>` to configure a client)

Always use `--json` for machine-readable output.
Run `ifc-lite schema` to discover script methods and usage hints before writing eval expressions.
```

### Best Practices for LLM Usage

1. **Always use `--json`** — structured output is easier to parse
2. **Use `eval` for complex queries** — more flexible than building flags
3. **Run `schema` first** — discover the API before writing code
4. **Pipe to `jq`** — for filtering and transforming JSON output
5. **Use `--count` for quick checks** — avoid loading full entity data when just counting
6. **Use `--all` with `query`** — get complete entity data in one call
7. **Use `create --from-json`** — for programmatic element creation from generated JSON

## Command Reference

The `georef` command reads, writes, checks and fixes georeferencing (`show`, `set`, `update`, `remove`, `check`, `fix`). See [Georeferencing](georeferencing.md) for flags and finding codes.

The `site-context` command builds one GLB of Swiss terrain, parcels and neighbouring buildings around a georeferenced model, a coordinate or an EGRID. It also imports local CityJSON/CityGML with `--import-city-model`, packages permitted rendered snapshots with `--freeze`, and verifies them offline with `--verify-frozen`. See [Site Context](site-context.md) for flags, file limits and the required attribution.

The `semantic` command reads JSON/SPARQL providers, generates shared profile artifacts, validates JSON or RDF, and operates an authenticated HTTPS relay. See [Headless semantic records](semantic-headless.md) for flags, result formats, credential references, and reproduction examples.

<!-- BEGIN GENERATED: cli-commands -->
| Command | Description |
|---------|-------------|
| `doctor` | Check CLI runtime, package versions and WASM binary |
| `info` | Model summary (schema, entities, storeys) |
| `query` | Query entities by type/properties/quantities |
| `structural` | Read analysis models, members, connections, loads, reactions and physical links |
| `props` | All properties for a single entity |
| `export` | Export data / geometry / daylight / energy / city model |
| `schedule` | Tabular schedule of one class (csv/json/md/html) or IFC 4D task schedule report |
| `diagnose-geometry` | CSG / opening diagnostics (failures, classification) |
| `extract-entities` | Isolate entities into a small, viewable standalone IFC |
| `anonymize` | Export selected objects + context as an anonymized IFC |
| `ids` | Validate a model against IDS rules (exit 0 pass / 1 fail / 2 not evaluated); audit, lint, format, diff and explain IDS files |
| `bcf` | Work with BCF collaboration files |
| `clash` | Detect geometric clashes between elements |
| `create` | Create IFC elements (29 types) |
| `eval` | Evaluate SDK expression |
| `run` | Execute a script against model |
| `schema` | Dump SDK API schema (for LLM tools) |
| `merge` | Merge multiple IFC files |
| `convert` | Convert between IFC schemas (--schema required for IFC/IFCX) |
| `diff` | Compare two IFC files |
| `git-diff` | Git external diff driver (element-level IFC semantic diff; also accepts Git's 1/7/9-arg forms) |
| `git-merge` | Git three-way merge driver for .ifc by GlobalId and content, with sequential ID renumbering |
| `git-setup` | Print (or with --write, apply) Git .gitattributes & diff.ifc.command setup for .ifc files |
| `rekey` | Carry a table keyed on old element keys across a revision |
| `validate` | Structural validation checks (--express: IFC EXPRESS schema rules; exit 2 when the file was not read completely) |
| `verify-receipt` | Check a signed receipt of certify.ifclite.dev against the IFC file (exit 0 genuine / 1 not genuine / 2 no answer) |
| `bsdd` | buildingSMART Data Dictionary lookup |
| `stats` | Model KPIs and health check (areas m2, volumes m3, in SI; unreadable units left out) |
| `lca` | Life cycle assessment (GWP, UBP, primary energy) via KBOB from lcadata.ch |
| `mutate` | Modify properties or attributes and save |
| `generate-spaces` | Derive IfcSpace from walls (slab/roof-aware height) |
| `derive-structural` | Derive a linked structural analysis model from beams, columns, slabs, walls |
| `storey` | Author storeys; geometry follows ("storey --help" for actions) |
| `georef` | Read, write, check and fix georeferencing ("georef --help") |
| `site-context` | Swiss terrain, parcel + neighbouring buildings around a georeferenced model as one GLB ("site-context --help") |
| `ask` | Natural language BIM queries |
| `view` | Interactive 3D viewer in browser |
| `analyze` | Query + visualize analysis results |
| `lod` | Generate lightweight LOD artifacts |
| `simplify` | Demesher: simplify meshes, write lighter IFC |
| `mcp` | Start an MCP server (files load over stdio) |
| `ext` | Manage IFClite extensions: validate, init, keygen, pack, sign, verify, test, capabilities ("ext --help") |
| `layer` | Layered change tracking over a local store (.ifc-lite/) |
| `ref` | Manage named refs in the layer store |
| `param` | Rows of a data package for a parametric definition (ifcx-param) as products in IFCX files ("param --help") |
| `oci` | Publish an IFC file to an OCI registry (any model argument may also be oci://...) |
| `gym` | reset/step/reward environment loop (JSONL over stdin/stdout) |
| `delivery` | Repeatable delivery check (structural + IDS + rule sets) from a saved recipe |
| `check` | Run a .rules.json information-validation rule set (same engine as the viewer) |
| `semantic` | Shared semantic profiles, SHACL and JSON/SPARQL providers |
| `flow` | Evaluate a node graph headlessly; pause and resume reviewed AI proposals |
<!-- END GENERATED: cli-commands -->


A Flow graph can use `review.snapshot` with `savedAnalysisRuns` or
`savedValidationReports` JSON params to inspect supplied historical evidence
against the currently loaded IFC. Source binding uses actual full-source and
columnar identity evidence without creating a mutation editor. The CLI does not
retain native session analyses across process restarts: a call without supplied
inputs is explicitly unsupported, and supplied provenance remains imported and
historical with incomplete native coverage. Export the graph with those params
and run it through the existing `ifc-lite flow run` command.

Unsupported native Review mode is refused before graph effects on CLI/viewer hosts. Supplied historical parameters and Player overrides remain supported; MCP additionally supports captured native Review. Validated restored nodes are not executed or required to reacquire their former services.

### Experimental retained OBJ export

The default `export --format obj` and explicit `--kernel exact` use the same exact engine.
The CLI requires Node.js 22 or later. The retained engine checks its own minimum of Node.js 20.6.
Retained export requires an independently built engine directory
prepared with `scripts/stage-cli-retained-engine.mjs`; the npm CLI includes no SMLib code.

```bash
ifc-lite export model.ifc --format obj --kernel retained --retained-engine /path/to/engine --retained-report coverage.json --out model.obj
```

`IFCLITE_RETAINED_ENGINE` supplies the engine directory when the flag is omitted.
The CLI checks every staged asset against `engine-manifest.json` before loading it.
Use only an engine you trust: these hashes detect changed assets, not build provenance.
Existing `--type`, `--where`, `--storey`, and `--limit` filters apply.
The retained export runs in a separate Node process. Its OBJ and optional report
are staged privately and published only after that process exits successfully.
A crash reports `RETAINED_PROCESS_FAILED` with its exit code or signal, leaves
existing destination files unchanged, and publishes no stdout payload. The CLI
does not retry the export or switch kernels. This contains process crashes; it
does not make the two final file copies an atomic transaction against disk errors.
Cancellation before publication leaves destinations unchanged. Once publication
starts, cancellation is deferred until output and staging cleanup finish.
The child inherits `NODE_OPTIONS` and selected explicit Node heap-limit and fatal-report
flags. Parent eval programs, loaders, and debugger ports are not forwarded.
On Node 24, the retained child disables V8 WASM code garbage collection to avoid
the wrapper-code reclamation race tracked in [Node #66366](https://github.com/nodejs/node/issues/66366).
Generated code remains allocated until the export child exits.
Retained publishes complete products only, with no exact fallback. Orphan type products
are included once per type, with all unreferenced maps placed at their MappingOrigin.
One unsupported map refuses the entire type. Instanced type-library shapes and
types with only curve maps that exact does not mesh are absent. OBJ headers state `retained final`
when every published product has discharged its obligations. If any published product leaves
obligations, the header lists their union and carries `PresentationObligationsUnmet`.
The report records each product’s matching `final` or shape-only marker and obligation list.
The optional `ifc-lite.retained-report/1` JSON contains engine identity, settings, coverage
(as a fraction), refusal counts, and products sorted by id with GlobalId values,
refusal code/origin or part metrics, opening cut counts (`cuts`), consumed-part counts (`consumedParts`), and unmet obligations. Volumes use unrounded f64
world coordinates, before OBJ's six decimal places. No timings are emitted.
Byte-identical eligible mapped products meeting the loaded engine’s minimum
occurrence count carry
`instanceGroup: { templateProductId, key }`. This describes sharing candidates;
the viewer separately verifies each pairing in bounded batches. OBJ always
bakes every occurrence, regardless of its instance group.
The command succeeds if at least one product was published. Invalid arguments,
missing/invalid engines, and zero publication fail without writing OBJ or report files.

Retained mapped finals support mirrors and nonuniform scales. Their linear transform is baked into object-local vertices, with outward triangle winding preserved; translation stays in the rigid world frame. Curved finals currently permit contraction or isometry only (largest singular value ≤ 1); larger scales refuse with `incomplete` before any kernel work. Mapped results whose profile has a partial arc (for example an arched door), whose extrusion is oblique, or that are swept disks also refuse with `incomplete`, because the kernel cannot certify an affine copy of those swept surfaces (swept disks use another SDK constructor with no surface-class certificate). Other SDK construction and conversion refusals still apply. The retained comparison harness reports the transform condition number (`affine_kappa`); it does not certify an unchanged facet-angle bound after nonuniform scale.

Retained opening subtraction runs each opening body value separately in relationship order.
A consumed host part refuses the complete product with `empty_result`; partial or whole-product
removal is not published. Unsupported opening geometry reports `opening_unsupported`, while
unsupported layer-axis families report `material_layer_strategy` before opening execution. Successful
opening cuts and plan-proven unvoided products discharge `OpeningClosure`. Material-layer hosts
publish planar or curved bands after opening cuts, with internal caps removed and a closed combined skin;
source-proven layer skips also discharge `MaterialLayers`. Together with `SurfaceNormals`,
`PersistentFaces` and `IfcAppearance`, this yields final products with an empty obligation list.
Every part reports persistent source face keys (`#item[>#opening]:role`) with triangle counts
and areas; unproven faces refuse `face_provenance_unproven`. Every published part also carries its
resolved appearance (`color`, `materialName`, `geometryItemId`): the IFC source decides, through the same
colour resolver the exact engine uses, so the retained and exact colours of a part are bitwise equal.
A face set's `IfcIndexedColourMap` and `IfcIndexedTriangleTextureMap` publish per source row, also
through a cut: the JSON report's `parts[].palette` lists one entry per triangle and `parts[].texture`
six source UV values per triangle, not V-flipped. A new vertex's UV interpolates its row's authored
triangle; reveals take the part colour and no UV. A map exact had to repair, an unreadable row, or a
texture on an `IfcPolygonalFaceSet` refuses `appearance_unsupported` instead of publishing a plain
colour. Retained OBJ carries neither palette nor UVs. An uncut `IfcTriangulatedFaceSet`
or `IfcPolygonalFaceSet` publishes its authored triangles in full f64 without a kernel call,
including an open shell, one persistent face key `row(k)` per authored row. A Boolean, opening
or affine copy stitches the closed solid first; an open shell or a set over 8,192 triangles refuses
`operation_unsupported` there, and so does a mirrored or non-uniform copy of one. A cut the kernel
itself refuses is `kernel_failure` for that product and keeps the worker. Band parts carry their own
material ID, colour and material name through exact’s resolver.
Retained OBJ emits per-corner `vn` records. Planar kernel faces use one plane normal,
verified against every face vertex. Other faces use an angle-weighted mean with a 10°
guard (twice the run’s tessellation angle tolerance) relative to each oriented triangle; caps and sharp bends remain creased. Zero-area and sliver facets contribute no weight and take their vertex/face group normal. Mirrored mapped finals are baked (reflection into positions and winding) before normals are generated, so their normals follow the outward winding; a part still carrying an unbaked negative frame refuses `incomplete`. The native compare summary reports off-plane shortcut fallbacks as `normalPlanarFallbacks`. Positions and triangles are unchanged. Unsupported tessellated bodies continue to refuse explicitly.

Retained material layers on supported straight and circular wall axes publish open
bands whose combined outer skin is closed. OBJ identifies each band with
`# layer <index> material #<id>` before its faces. Report parts include optional
`layer: { index, materialId }` metadata; their `volumeM3` is measured before the
internal interface caps are removed. The product's `volumeM3` measures the published
assembled outer skin after seam conformity. For non-layer parts, `volumeM3` is
reported as `null` unless every edge is used once in each direction, counted on
the placed corner coordinates as in the native comparison (rejecting open shells,
reversed or doubled faces, non-manifold edges, repeated-corner triangles, and
two closed bodies in one part that touch along a whole edge); any product
containing such a part also reports `volumeM3: null` (even where the volume sum
would overflow) while its shape is still exported to OBJ. In mixed products,
ordinary parts are checked one by one while wall-layer bands keep their own
rule. Closed bodies turned completely inside out, a doubled single triangle
(keeps `0`), an inward shell lying outside another closed shell (an inward shell
inside a body can be a real hollow; only one outside is wrong), and geometric
self-intersections without a repeated edge keep their computed volume (an
intersection that also repeats an edge can lose its number). The report includes
`layeredProducts` and
`bands` counts. Failed cap matching or seam validation refuses the whole product
with `layer_caps_unresolved`.

Each surviving material-band triangle keeps the host or opening source face key,
qualified with `;band(<index>)`. Internal interface caps have no published key.
Band-phase transport retirements use a separate four-replacement allowance;
exhaustion refuses later layered products before kernel work while preserving
non-layer recovery. Known synchronized band kernel refusals keep the live worker.

The comparison `summary.json` contains band/cap timings and maximum seam displacement; the reproducible CLI product report omits these diagnostics. Timings measure their own phases without restarting the product deadline.
