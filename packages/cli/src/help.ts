/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The CLI's `--help` text. Split out of `index.ts` (module-size ratchet,
 * #5138 PR 7b added the `check` command line and pushed `index.ts` over
 * 400 lines) — pure data, no logic, so it carries no behaviour of its own.
 */

export function buildHelp(version: string): string {
  return `
  ifc-lite v${version} — BIM toolkit for the terminal

  Usage: ifc-lite <command> [options]

  Commands:
    doctor    [--json]                           Check CLI runtime, package versions and WASM binary
    info      <file.ifc>                          Model summary (schema, entities, storeys)
    query     <file.ifc> [--type T] [--json]      Query entities by type/properties/quantities
              [--select "IfcWall, Pset_WallCommon.FireRating=2HR"]  IfcOpenShell-style selector (classes union with --type; properties AND with --where)
    structural <file.ifc> [--json]                Read analysis models, members, connections, loads, reactions and physical links
    props     <file.ifc> --id <N>                 All properties for a single entity
    export    <file.ifc> --format csv|json|ifc|obj|gltf|glb|jsonld|step|ifcx|usd|3dm|hbjson|dfjson|cityjson|cityjsonseq|geoparquet  Export data / geometry / energy / city model
              3dm: --units source|meters|millimeters|centimeters|feet|inches
                   --coordinates local|world --layers spatial-class|class|presentation
                   --properties all|attributes|none --3dm-version 7|8
                   --no-instancing --no-spaces --no-normals --layer-slicing
    schedule  <file.ifc> --type T --columns "H=path,..."  Tabular schedule of one class (csv/json/md/html) or IFC 4D task schedule report
              [--preset door|window|space|wall|material-takeoff]  default type+columns (flags override)
              [--where PsetName.Prop=Value] [--format csv|json|md|html]  path = attr | Pset.Prop | Qto.Qty
              [--sort "Header[:asc|desc],..."]  multi-key row sort by column HEADER (numbers numeric, nulls last)
              [--group-by "Header,..."]  contiguous groups, ordered by group key (asc, or --sort's dir)
              [--subtotals "count|sum:H|avg:H|min:H|max:H,..."]  subtotal row per group + grand total
                 (without --group-by: grand total only; CSV/md label the group column, JSON marks __row)
              [--spec spec.json]  load a saved schedule definition (beats --preset; an explicit flag beats both)
              [--save spec.json]  persist this invocation's resolved definition for --spec reuse
              tasks <file.ifc> [--json] [--format table|json|csv]  IFC 4D work schedule report (tasks, start/finish dates, dependencies, calendars)
    diagnose-geometry <file.ifc> [--json]        CSG / opening diagnostics (failures, classification)
                      [--product ID|GUID] [--type T]  Filter worst-hosts detail to one product/type
    extract-entities <file.ifc> --out F          Isolate entities into a small, viewable standalone IFC
                      [--product ID|GUID] [--type T] [--storey S] [--detect] [--view]  by GUID/type/storey or auto-triage
                      Preserves attached materials, property sets, types, documents and approvals (not redaction; use anonymize)
    anonymize <file.ifc> --out F                 Export selected objects + context as an anonymized IFC
                      [--id N,...] [--guid G,...] [--type T] [--storey S]
                      [--keep-psets] [--keep-names] [--keep-other-names] [--keep-currency]
                      [--no-rel-voids-element] [--no-rel-fills-element] [--no-rel-defines-by-type]
                      [--no-rel-associates-material] [--no-rel-aggregates] [--no-rel-nests]
                      [--connect-depth N] [--guid-map F] [--json]
    ids       <file.ifc> <rules.ids>              Validate a model against IDS rules; audit, lint, format, diff and explain IDS files
              audit <rules.ids> [--json]          IDS 1.0 conformance audit (exit 1 on errors)
              lint <rules.ids> [--json] [--rules C,...] [--severity C=error|warning|info|off,...] [--fail-on error|warning|info|never]
              fmt <rules.ids> [--check|--write]   Canonical formatting (--check exits 1 when the file would change)
              diff <before.ids> <after.ids> [--json|--md]  Semantic diff (exit 1 when the documents differ)
              explain <rules.ids> [--lang en|de|fr] [--md]  Plain-language rendering of every specification
              subcommands exit 2 on a usage error, unreadable input, or a file this build cannot write without loss
    bcf       <create|list|add-comment>           Work with BCF collaboration files
    clash     <file.ifc> [--matrix] [--bcf F]      Detect geometric clashes between elements
    create    <type> [options] --out F             Create IFC elements (29 types)
    eval      <file.ifc> "<expression>"           Evaluate SDK expression
    run       <script.js> <file.ifc>              Execute a script against model
    schema                                        Dump SDK API schema (for LLM tools)
    merge     <f1.ifc> <f2.ifc> --out F           Merge multiple IFC files
    convert   <file.ifc|file.ifcx> --schema VER --out F  Convert between IFC schema versions
    diff      <f1.ifc> <f2.ifc>                   Compare two IFC files
              [--by-content] [--identity-out F] [--identity-in F]  Match re-GUIDed elements by content; save/replay the identity map
              [--geometry] [--split-merge] [--successors]  Wasm mesh pass: world geometry hashes/boxes/volumes; split/merge + successor claims
              [--lineage-out F] [--lineage-in F] [--accept F] [--key-from Tag|Pset.Prop]  Lineage for rekeying external data; authored key
    rekey     <table.csv|json> --lineage F --out F  Carry a table keyed on old element keys across a revision
    validate  <file.ifc> [--express] [--json]     Structural validation checks (--express: IFC EXPRESS schema rules)
              [--express]                         Run @ifc-lite/validate EXPRESS checks (WHERE, UNIQUE, INVERSE, global, header, duplicate IDs; exit 0 valid / 1 invalid / 2 unsupported, not-evaluated or error)
    bsdd      <class|search|psets|qsets> <arg>     buildingSMART Data Dictionary lookup
    stats     <file.ifc>                          Model KPIs and health check (areas m2, volumes m3, in SI; unreadable units left out)
    lca       <file.ifc> [--json|--csv|--format table|json|csv]  Life cycle assessment (GWP, UBP, primary energy) via KBOB from lcadata.ch
              [--mass-range min|mean|max] [--separator CHAR] [--out F]  Per-material breakdown, totals, and uncalculated shares by reason
              [--assign MATERIAL=CODE ...] [--min-score N]  Replace an automatic KBOB match (2.002 from a spreadsheet = 02.002);
                                                  leave matches scoring below N unassigned (default 0.5)
              [--dataset FILE | --edition E [--refresh]]  KBOB data (default 2009-1-2022-v9.0): fetched from lcadata.ch once and cached, or a file
    mutate    <file.ifc> --id N --out F           Modify properties or attributes and save
              --set P=V | --rename Old=New        Rename a set or use Set.Old=Set.New or Source.Prop=Target.Prop
    generate-spaces <file.ifc> --out F           Derive IfcSpace from walls (slab/roof-aware height)
    derive-structural <file.ifc> --out F         Derive a linked structural analysis model from beams, columns, slabs, walls
    storey    <file.ifc> list|add|rename|edit|delete|constrain|copy  Author storeys; geometry follows ("storey --help" for actions)
              list [--json]                       Storeys with elevation, floor-to-floor height and element count
              add --from S [--below] | --name N --elevation M  Add a storey (from a neighbour: its naming and spacing)
              rename --storey S --name N | edit --storey S --elevation M | --floor-height M
              constrain --element ID --top fixed|storeyAbove|storey|slab|roof [--target ID]
              copy --ids ID,... --to S [--to S ...]
              delete --storey S [--move-to S | --delete-contents]  Each writes --out F; --dry-run writes nothing
    georef    show|set|update|remove|check|fix <file.ifc>  Read, write, check and fix georeferencing ("georef --help")
              show [--json]                       IfcMapConversion/IfcProjectedCRS (IFC2X3: ePSet_MapConversion), rotation, units
              set --out F (--crs N|--epsg C) --map-unit U --eastings E --northings N --height H [--rotation DEG] [--replace]
              update --out F [--eastings E ...] | remove --out F  Fail closed: nothing is guessed, nothing written on refusal
              check [--json] [--fail-on L] [--allow-network]  Diagnose: finding codes, fixes, LoGeoRef; exit 1 on errors
              fix --out F [--apply ID] [--value PATH=V] [--dry-run]  Apply the safe fixes, write F, check it again
    site-context <file.ifc> --out F             Swiss terrain, parcel + neighbouring buildings around a georeferenced model as one GLB ("site-context --help")
              [--centre E,N | --egrid CH...] [--radius M] [--layers terrain,parcel,buildings,vegetation] [--resolution auto|M] [--json] [--offline] [--cache-dir D]
    ask       <file.ifc> "<question>"            Natural language BIM queries
    view      <file.ifc> [--port N]              Interactive 3D viewer in browser
    analyze   <file.ifc> --viewer <port>        Query + visualize analysis results
    lod       <file.ifc> --level 0|1            Generate lightweight LOD artifacts
    simplify  <file.ifc> --out F [--level 1..5] [--ids 1,2,...] [--json]  Demesher: simplify meshes, write lighter IFC
    mcp       [files…] [--transport stdio|http] Start an MCP server (files load over stdio)
              install --client <claude-code|claude-desktop|cursor|vscode> [--dry-run]  Add the MCP server to a client's config
    ext       <subcommand> [args]                Manage IFClite extensions: validate, init, keygen, pack, sign, verify, test, capabilities ("ext --help")
    layer     <publish|diff|merge|log|bake|...>    Layered change tracking over a local store (.ifc-lite/)
    ref       <list|create|move|protect>           Manage named refs in the layer store
    oci       push <oci://host/repo:tag> <model.ifc>  Publish an IFC file to an OCI registry (any model argument may also be oci://...)
              [--overwrite] [--annotation key=value]... [--json]  replace an existing tag; extra manifest annotations
    gym       --model <file.ifc> | --seed <n>      reset/step/reward environment loop (JSONL over stdin/stdout)
    delivery  <recipe.json> [--json] [--out F] [--html F]  Repeatable delivery check (structural + IDS + rule sets) from a saved recipe
              recipe: {"models":["m.ifc"],"structural":true,"ids":["rules.ids"],"rules":["checks.rules.json"]}, paths relative to the recipe file
    check     <model.ifc>... --rules <file.rules.json>     Run a .rules.json information-validation rule set (same engine as the viewer)
              [--format json|table] [--fail-on error|warning]  exit 0 all pass / 1 any fail / 2 rule error or unreadable input
    semantic  <validate|query|assets|serve> [--json] [--out F]  Shared semantic profiles, SHACL and JSON/SPARQL providers
              validate <records.json|graph.ttl> [--profile F] [--rdf] [--shapes F] [--graph-format turtle|nquads|jsonld]  exit 0 conforms / 1 findings
              query --endpoint URL --host HOST [--query F] [--kind json|select|construct] [--bearer-env NAME] [--relay-provider ID] [--allow-loopback-http]
              serve --config F --cert F --key F [--port N]  Authenticated HTTPS relay (env credential references only)
              assets [--profile F] [--artifact schema|context|shapes|vocabulary|profile]  Generate profile artifacts
    flow      <run|resume|review|describe|validate|digest> <graph.flow.json> [<file.ifc>] [--input k=v] [--grant capability] [--out F] [--checkpoint F]  Evaluate a node graph headlessly; pause and resume reviewed AI proposals
              bcf list [--page-size N] [--after CURSOR] | check <entryId> --allow-host HOST [--token-env NAME] [--confirm-owner-stopped] [--confirm-full-read-access] | reconcile <entryId> --guid GUID | confirm-absent <entryId>  Inspect and reconcile durable BCF writes

  Options:
    --help, -h           Show help
    --version, -v        Show version
    --json               Output as JSON (machine-readable)
    --verbose            Show parser + geometry diagnostics (stderr)
    --quiet              Errors only
    --debug              Verbose + stack traces on error
    --log-level <level>  error|warn|info|debug (explicit wins over shorthands)

  Examples:
    ifc-lite info model.ifc
    ifc-lite query model.ifc --type IfcWall --json
    ifc-lite query model.ifc --type IfcDoor --props --limit 5
    ifc-lite query model.ifc --type IfcWall --materials --classifications --json
    ifc-lite query model.ifc --type IfcWall --all --json
    ifc-lite query model.ifc --type IfcWall --quantity-names
    ifc-lite query model.ifc --type IfcWall --sum GrossSideArea
    ifc-lite query model.ifc --type IfcWall --group-by material --json
    ifc-lite query model.ifc --spatial --summary
    ifc-lite query model.ifc --spatial
    ifc-lite props model.ifc --id 42
    ifc-lite export model.ifc --format csv --type IfcWall --columns Name,Type,GlobalId
    ifc-lite export model.ifc --format json --type IfcWall,IfcDoor
    ifc-lite export model.ifc --format glb --name-by-global-id --out model.glb
    ifc-lite export model.ifc --format cityjson --out model.city.json
    ifc-lite export model.ifc --format geoparquet --out footprints.parquet
    ifc-lite schedule model.ifc --type IfcDoor --columns "Name=Name, Mark=Pset_DoorCommon.Reference"
    ifc-lite schedule model.ifc --type IfcWall --columns "Name,Qto_WallBaseQuantities.NetVolume" --where Pset_WallCommon.IsExternal=true --format json
    ifc-lite schedule model.ifc --type IfcDoor --columns "Name=Name, Fire=Pset_DoorCommon.FireRating, Area=Qto_DoorBaseQuantities.Area" --group-by Fire --sort "Area:desc" --subtotals "count, sum:Area"
    ifc-lite schedule model.ifc --preset door
    ifc-lite schedule model.ifc --preset material-takeoff --format json
    ifc-lite schedule model.ifc --preset door --format md
    ifc-lite schedule model.ifc --preset door --format html > doors.html
    ifc-lite schedule model.ifc --preset door --save door-schedule.json
    ifc-lite schedule model.ifc --spec door-schedule.json --format json
    ifc-lite schedule tasks model.ifc
    ifc-lite schedule tasks model.ifc --json
    ifc-lite schedule tasks model.ifc --format csv
    ifc-lite diagnose-geometry model.ifc --json
    ifc-lite diagnose-geometry model.ifc --type IfcWall
    ifc-lite diagnose-geometry model.ifc --product 0YvCT2_$X3_xJG3rzD8L_8
    ifc-lite ids model.ifc requirements.ids --json
    ifc-lite bcf create --title "Missing door" --out topic.bcf
    ifc-lite clash model.ifc --matrix --json
    ifc-lite clash model.ifc --a "IfcDuct*|IfcPipe*" --b "IfcWall*" --mode clearance --clearance 0.05
    ifc-lite clash model.ifc --matrix --bcf clashes.bcfzip
    ifc-lite create wall --height 3 --thickness 0.2 --start 0,0,0 --end 5,0,0 --out wall.ifc
    ifc-lite create stair --number-of-risers 12 --riser-height 0.175 --width 1.2 --out stair.ifc
    ifc-lite create door --width 0.9 --height 2.1 --position 0,0,0 --out door.ifc
    ifc-lite create i-shape-beam --start 0,0,3 --end 5,0,3 --out beam.ifc
    ifc-lite create wall --from-json --out w.ifc < params.json
    ifc-lite create wall --pset '{"Name":"Pset_WallCommon","Properties":[{"Name":"IsExternal","NominalValue":true}]}' --out w.ifc
    ifc-lite create wall --material '{"Name":"Concrete","Category":"Structural"}' --out w.ifc
    ifc-lite create wall --color 0.8,0.2,0.2 --out w.ifc
    ifc-lite eval model.ifc "bim.query().byType('IfcWall').count()"
    ifc-lite eval model.ifc "bim.storeys().map(s => s.name)"
    ifc-lite run analysis.js model.ifc
    ifc-lite schema
    ifc-lite schema --compact
    ifc-lite merge arch.ifc struct.ifc mep.ifc --out federated.ifc
    ifc-lite convert model.ifc --schema IFC4 --out model-ifc4.ifc
    ifc-lite diff model-v1.ifc model-v2.ifc --json
    ifc-lite diff model-v1.ifc model-v2.ifc --by-entity
    ifc-lite diff model-v1.ifc model-v2.ifc --by-content --identity-out renames.json
    ifc-lite diff model-v1.ifc model-v2.ifc --identity-in renames.json
    ifc-lite diff model-v1.ifc model-v2.ifc --geometry --split-merge --successors --json
    ifc-lite diff model-v1.ifc model-v2.ifc --key-from Pset_Asset.AssetId --lineage-out lineage.json
    ifc-lite rekey costs.csv --lineage lineage.json --key-column GlobalId --out costs-v2.csv
    ifc-lite validate model.ifc --json
    ifc-lite validate model.ifc --express --json
    ifc-lite lca model.ifc
    ifc-lite lca model.ifc --json
    ifc-lite lca model.ifc --csv --out lca.csv
    ifc-lite lca model.ifc --assign "Mauerwerk=02.002"
    ifc-lite bsdd class IfcWall
    ifc-lite bsdd search "concrete wall"
    ifc-lite bsdd psets IfcWall
    ifc-lite ask model.ifc "how many walls?"
    ifc-lite ask model.ifc "window-wall ratio" --json
    ifc-lite ask model.ifc "list materials" --explain
    ifc-lite view model.ifc
    ifc-lite view model.ifc --port 3456
    curl -X POST http://127.0.0.1:3456/api/command -H 'Content-Type: application/json' -d '{"action":"colorize","type":"IfcWall","color":[1,0,0,1]}'
    ifc-lite analyze model.ifc --viewer 3456 --type IfcWall --missing "Pset_WallCommon.FireRating" --color red
    ifc-lite analyze model.ifc --viewer 3456 --type IfcSlab --where "GrossArea>100" --color orange --isolate
    ifc-lite analyze model.ifc --viewer 3456 --type IfcWall --heatmap "Qto_WallBaseQuantities.GrossSideArea"
    ifc-lite analyze model.ifc --viewer 3456 --rules rules.json --json
    ifc-lite lod model.ifc --level 0 --out model.lod0.json
    ifc-lite lod model.ifc --level 1 --out model.glb --meta model.lod1.json
    ifc-lite mcp model.ifc
    ifc-lite mcp model.ifc --read-only
    ifc-lite mcp arch.ifc struct.ifc
    ifc-lite mcp --transport http --port 8765 --token abc
    ifc-lite mcp install --client claude-desktop --dry-run
    ifc-lite georef show model.ifc --json
    ifc-lite georef check model.ifc
    ifc-lite georef fix model.ifc --out fixed.ifc
    ifc-lite georef set model.ifc --epsg 2056 --map-unit METRE --eastings 2600000 --northings 1200000 --height 400 --rotation 12.5 --out geo.ifc
    ifc-lite site-context geo.ifc --radius 300 --layers terrain,parcel,buildings --out context.glb --json
    ifc-lite oci push oci://ghcr.io/acme/tower-model:rev-c tower.ifc
    ifc-lite ref create main
    ifc-lite layer publish delta.ifcx --base main --intent "Set fire ratings" --scope "model.mutate:Pset_FireSafety*@IfcWall"
    ifc-lite layer merge blake3:abc123 --into main --preview
    ifc-lite layer log main
    ifc-lite layer bake main -o flat.ifcx
    ifc-lite gym --model model.ifc --checks schema,clash
    ifc-lite gym --model model.ifc --checks schema,clash,ids --ids rules.ids
    ifc-lite gym --seed 42 --checks schema,clash

  Pipe-friendly:
    ifc-lite query model.ifc --type IfcWall --json | jq '.[].name'
    ifc-lite export model.ifc --format csv --type IfcSlab > slabs.csv
    echo '{"Start":[0,0,0],"End":[10,0,0],"Height":3}' | ifc-lite create wall --from-json --out w.ifc

  Create element types:
    wall, slab, column, beam, stair, roof, gable-roof, door, window,
    wall-door, wall-window, ramp, railing, plate, member, footing, pile,
    space, curtain-wall, furnishing, proxy, circular-column,
    hollow-circular-column, i-shape-beam, l-shape-member, t-shape-member,
    u-shape-member, rectangle-hollow-beam

  gym protocol (newline-delimited JSON, one command per stdin line):
    On start:            {"type":"reset","observation":{entityCounts,storeyCount,schema,bounds},"channels":{...}}
    -> {"type":"step","ops":[{"op":"setProperty"|"setAttribute"|"deleteProperty", ...}]}
    <- {"type":"reward","channels":{schema:{score,...},clash:{score,...},ids:{score,...}},"done":false}
    -> {"type":"reset"}               reloads the pristine model, replies like the initial reset
    -> {"type":"reset","seed":8}      episode factory: swaps to a generated World Gym benchmark
                                      model (optional "family"/"corrupt"/"corruptRate" fields);
                                      needs the repo checkout (tools/world-gym). Also on start via
                                      --seed <n> [--family ...] [--corrupt|--no-corrupt|--corrupt-rate p].
                                      Generated-episode resets add "episode":{seed,family,corrupted}.
    -> {"type":"close"}               exits 0
    Malformed input replies {"type":"error","message":"..."} instead of crashing.
    v0 ops: setProperty/setAttribute/deleteProperty only (mirrors bim.mutate's method
    names). Geometry-creating ops are out of scope for v0.

  Learn more: https://ifclite.com
`;
}

/**
 * The `Commands:` block, as a map from command name to its rows (the command's
 * own line plus any deeper-indented continuation lines).
 *
 * Derived from the same literal `buildHelp` returns rather than a second
 * hand-written table: `scripts/docs/generate-docs-sections.mjs` already parses
 * that block for the docs table, so a per-command help built any other way
 * would be a third place to forget when a flag changes.
 *
 * A command row starts at exactly four spaces then the name; continuation rows
 * are indented deeper. Long names (`diagnose-geometry`, `extract-entities`)
 * leave only ONE space before their `<args>`, so the gap is `\s+`, not `\s{2,}`.
 */
function parseCommandBlock(help: string): Map<string, string[]> {
  const block = help.match(/\n {2}Commands:\n([\s\S]*?)\n {2}Options:/);
  const commands = new Map<string, string[]>();
  if (!block) return commands;

  let current: string[] | undefined;
  for (const line of block[1].split('\n')) {
    const head = line.match(/^ {4}([a-z][\w-]*)\s+\S/);
    if (head) {
      current = [line];
      commands.set(head[1], current);
    } else if (current && /^ {6,}\S/.test(line)) {
      current.push(line);
    } else if (line.trim() === '') {
      current = undefined;
    }
  }
  return commands;
}

/**
 * Help for ONE command.
 *
 * `ifc-lite <command> --help` used to print the global help for all 37
 * commands, because `index.ts` tested `args.includes('--help')` before
 * dispatch and `args` still held the command name (#5527). The CLI's own docs
 * tell LLM users to "discover all capabilities by running `ifc-lite --help`";
 * there was no second level to discover.
 *
 * Returns `null` for a name the help text does not document, so the caller can
 * fall back to the global help rather than print an empty section.
 */
export function buildCommandHelp(version: string, command: string): string | null {
  const rows = parseCommandBlock(buildHelp(version)).get(command);
  if (!rows) return null;
  return [
    ``,
    `  ifc-lite ${command} — see \`ifc-lite --help\` for every command`,
    ``,
    ...rows,
    ...(command === 'export' ? [
      '', '  CityJSON (--format cityjson|cityjsonseq):',
      '    --scale STEP                 Vertex grid in output units (default 0.001)',
      '    --blocks-only                Buildings as LoD0/LoD1 only; no room/element geometry',
      '', '  GeoParquet (--format geoparquet, requires --out):',
      '    One row per entity, plan footprint as WKB; EPSG CRS when IfcMapConversion resolves',
      '', '  Experimental:',
      '    --kernel exact|retained       Geometry kernel (default: exact)',
      '    --retained-engine DIR        Staged engine; or IFCLITE_RETAINED_ENGINE (engine minimum 20.6, CLI requires Node >=22)',
      '    --retained-report FILE       Deterministic JSON coverage and refusals',
      '    Retained requires --format obj; fully presented products are final.',
      '    Otherwise shape-only, marked PresentationObligationsUnmet.',
      '    No exact fallback. Zero published products fails without writing files.',
    ] : []),
    ``,
    `  Full reference: https://ifclite.dev/docs/guide/cli/`,
    ``,
  ].join('\n');
}
