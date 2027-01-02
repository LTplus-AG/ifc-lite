---
name: use-ifclite
description: >-
  Work with IFC / BIM files (.ifc, .ifcx, IFC2X3 / IFC4 / IFC4X3 / IFC5) from the
  terminal using the ifc-lite CLI — inspect, query, validate (IDS), export
  (CSV/JSON/IFC/glTF/GeoParquet; BOS Parquet via `@ifc-lite/export`), create elements, merge, convert schema versions,
  diff, clash-check, run BCF collaboration, and script the SDK. Use whenever a
  task involves reading, analysing, generating, or editing IFC building models,
  or when the user mentions IFC, BIM, BCF, IDS, or buildingSMART. Also covers
  running ifc-lite as an MCP server for tool-calling agents.
---

# Using ifc-lite

`ifc-lite` is a headless BIM toolkit for IFC files. It was built for LLM
terminals: many commands accept `--json` (use `--format json` for tabular JSON from
`export` or `schedule`), and **stdout is data, stderr is status**. Check each
command's help for its output and exit codes. Prefer it over hand-parsing IFC text.

## Start here

Run `ifc-lite --help` to choose a command. For an existing file, start with `ifc-lite info model.ifc --json`. Before `eval` or `run`, inspect `ifc-lite schema`.

```bash
ifc-lite --help                  # all commands
ifc-lite info model.ifc --json   # schema version, entity counts, storeys, top types
ifc-lite schema                  # full SDK API as JSON — read before writing eval/run code
```

If `ifc-lite` isn't installed, run via `npx @ifc-lite/cli <command>` or install
with `npm install -g @ifc-lite/cli`.

## Core workflows

```bash
# Query entities (use exact IFC type names; comma-separated for multiple)
ifc-lite query model.ifc --type IfcWall --json
ifc-lite query model.ifc --type IfcWall --where "Pset_WallCommon.IsExternal=true" --json
ifc-lite query model.ifc --type IfcWall --all --json    # props, quantities, materials, classifications, relationships
ifc-lite query model.ifc --type IfcDoor --count

# Inspect one entity fully
ifc-lite props model.ifc --id 42

# Export (use `schedule` for a readable list and `export --format csv` for raw rows)
ifc-lite schedule model.ifc --preset door --format md
ifc-lite export model.ifc --format csv --type IfcWall --columns Name,GlobalId,Pset_WallCommon.FireRating --out walls.csv
ifc-lite export model.ifc --format ifc --schema IFC4 --out model-v4.ifc

# Check a file:
#   validate checks structure. Add --express for EXPRESS rules.
#   ids checks a model against an IDS and exits 1 for failed specifications or an empty ruleset.
#   check runs your own rules.
#   ids lint checks the IDS file itself.
ifc-lite validate model.ifc --json
ifc-lite ids model.ifc requirements.ids --json
ifc-lite check model.ifc --rules checks.rules.json
ifc-lite ids lint requirements.ids --json

# Create IFC from scratch (29 accepted names, including two hosted forms that cannot run alone)
ifc-lite create wall --start 0,0,0 --end 5,0,0 --height 3 --thickness 0.2 --out wall.ifc

# Combine / convert / compare
ifc-lite merge arch.ifc struct.ifc mep.ifc --out federated.ifc
ifc-lite convert model.ifc --schema IFC4 --out v4.ifc     # or --schema IFC5 for IFCX
ifc-lite diff v1.ifc v2.ifc --by-entity --json

# Models in an OCI registry: any model argument may be oci://host/repo:tag
# (creds via IFC_LITE_OCI_USERNAME+IFC_LITE_OCI_PASSWORD or IFC_LITE_OCI_TOKEN)
ifc-lite info oci://ghcr.io/acme/tower-model:rev-b --json
# Publish a local .ifc (refuses an existing tag unless --overwrite; .ifczip not yet)
ifc-lite oci push oci://ghcr.io/acme/tower-model:rev-c tower.ifc --json
```

## The power tools: `eval` and `run`

When no flag fits, drop into the full SDK. The `bim` object is the entire
`@ifc-lite/sdk` surface (discover it with `ifc-lite schema`).

```bash
ifc-lite eval model.ifc "bim.query().byType('IfcWall').count()"
ifc-lite eval model.ifc "bim.storeys().map(s => s.name)"
ifc-lite run analysis.js model.ifc           # a .js file with `bim` in scope in the script body
```

`ifc-lite ask model.ifc "how many walls?"` maps plain-English questions to common
recipes — handy for quick one-offs, but `eval` is more precise. In standalone
Node/TypeScript scripts, open files with `openModel` from `@ifc-lite/sdk/headless`
and use `bim.query()` (`bim.query.byType()` is only inside the viewer sandbox).

For the **command overview and selected flags** (`create` accepted names,
`export`, `schedule`, `ids`, `bsdd`, `lod`, `flow`, `view`/`analyze`), read
[`cli-reference.md`](./cli-reference.md). For any other command, run
`ifc-lite <command> --help`.

## Rules that keep IFC output correct

These are non-negotiable when emitting IFC names or editing models:

- **Exact IFC EXPRESS names, never aliases.** Types like `IfcWallStandardCase`,
  relationships like `IfcRelAggregates` (not `Aggregates`). Attributes in IFC
  PascalCase: `GlobalId`, `Name`, `Description`, `ObjectType`.
- **STEP type names are stored UPPERCASE.** Don't hand-case them — query
  results already carry the resolved IFC type in `EntityData.type` (e.g.
  `entity.type === 'IfcWall'`), so read that instead of reconstructing it.
- **Single vs federated models are both first-class.** In our viewer, pass the
  numeric `globalId` to `resolveEntityRef` to recover the model and `expressId`,
  including edited entities. The single-model fallback uses
  `globalId === expressId`. For your own read-only renderer use
  `federationRegistry`. In scripts keep the entity ref and read the active model
  ID with `bim.model.activeId()`.
- **`--where` filters** use `PsetName.PropName=Value` (e.g.
  `Pset_WallCommon.IsExternal=true`).
- **Coordinates are IFC Z-up** `[x, y, z]` when creating elements.

## Tips for agent use

1. Use `--json` on `query`, `info`, `validate` and `diff`. `props` always prints JSON. For `export` or `schedule` use `--format json`. Pipe to `jq` for filtering.
2. Run `ifc-lite schema` before writing `eval`/`run` code.
3. Use `--count` for quick counts; `--all` to get full entity data in one call.
4. Use `create --from-json` (reads stdin) for programmatic generation.
5. Don't loop calling per-entity extraction; fetch in bulk with `query --all`.

## Running as an MCP server (tool-calling agents)

For agents that speak the Model Context Protocol, `@ifc-lite/mcp` exposes more
than 100 typed BIM tools, subject to session scope (model/query/IDS/BCF/clash/
export/viewer/mutation/storeys/layers/flow), plus pre-baked prompts.

```bash
# With the CLI installed:
ifc-lite mcp ./model.ifc                       # stdio transport (default)
ifc-lite mcp install --client claude-code      # also: claude-desktop, cursor, vscode

# Without the CLI installed:
npx -y @ifc-lite/mcp ./model.ifc
```

In Claude Code, install the `ifc-lite` plugin from this repository if you also want this skill and the viewer bridge:

```bash
claude plugin marketplace add LTplus-AG/ifc-lite
claude plugin install ifc-lite@ifc-lite
```

Optional launch modes (`--read-only`, multiple files, `--bridge`, HTTP transport, `--viewer`), tool families, the discovery-first calling pattern and interactive result surfaces are documented in [`mcp-tools.md`](./mcp-tools.md).
