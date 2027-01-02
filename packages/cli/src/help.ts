/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The CLI's `--help` text. Split out of `index.ts` (module-size ratchet,
 * #5138 PR 7b added the `check` command line and pushed `index.ts` over
 * 400 lines) — pure data, no logic, so it carries no behaviour of its own.
 *
 * Examples, footer text, and per-command detail live in sibling modules
 * (`help-examples.ts`, `help-command.ts`) so the `Commands:` block stays
 * right here where `scripts/docs/generate-docs-sections.mjs` parses it.
 */

import { HELP_EXAMPLES, HELP_FOOTER } from './help-examples.js';
import { formatCommandHelp } from './help-command.js';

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
    export    <file.ifc> --format csv|json|ifc|obj|gltf|glb|jsonld|step|ifcx|usd|usdz|radiance|3dm|hbjson|dfjson|cityjson|cityjsonseq|geoparquet  Export data / geometry / daylight / energy / city model
              usdz: --out <file.usdz> [--units centimeters|meters] [--up-axis Y|Z] [--no-center] [--no-textures]
              radiance: --out <dir|file.zip> [--latitude D --longitude D] [--elevation M] [--date ISO]
                        [--sky cie-clear|cie-overcast|uniform] [--turbidity 1.5-8.5] [--horizontal-illuminance LUX]
                        [--workplane-height M] [--grid-spacing M] [--wall-offset M] [--north DEG]
                        [--ground-reflectance R] [--glazing-transmittance T]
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
                      [--no-rel-voids-element] [--no-rel-projects-element] [--no-rel-adheres-to-element]
                      [--no-rel-fills-element] [--no-rel-defines-by-type]
                      [--no-rel-associates-material] [--no-rel-aggregates] [--no-rel-nests]
                      [--connect-depth N] [--guid-map F] [--json]
    ids       <file.ifc> <rules.ids>              Validate a model against IDS rules (exit 0 pass / 1 fail / 2 not evaluated); audit, lint, format, diff and explain IDS files
              [--json] [--locale en|de|fr]        Full JSON report (with summary.notEvaluatedSpecifications) or localized text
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
    convert   <file.ifc|file.ifcx> --schema VER --out F  Convert between IFC schemas (--schema required for IFC/IFCX)
              [--ifcx-mode embed|products]  For IFCX to IFC4 or IFC4X3, embed (default) preserves the document.
                                    products writes IFC types, ports and properties without the original document.
              [--ifcx-geometry stored|solids]  With products, use stored triangles (default) or evaluate extrusions
                                    and revolutions. Reports where triangles are retained.
              <file.ags> [--schema IFC4X3] [--crs CRS] [--diameter M] [--no-rebase] --out F  Convert AGS 4 ground data -> IFC4X3
    diff      <f1.ifc> <f2.ifc>                   Compare two IFC files
              [--by-content] [--identity-out F] [--identity-in F]  Match re-GUIDed elements by content; save/replay the identity map
              [--geometry] [--split-merge] [--successors]  Wasm mesh pass: world geometry hashes/boxes/volumes; split/merge + successor claims
              [--lineage-out F] [--lineage-in F] [--accept F] [--key-from Tag|Pset.Prop]  Lineage for rekeying external data; authored key
    git-diff  <old.ifc> <new.ifc> [--json]        Git external diff driver (element-level IFC semantic diff; also accepts Git's 1/7/9-arg forms)
              [--no-geometry] [--color|--no-color] [--max-bytes N] [--max-entities N]
    git-merge <base> <ours> <theirs> [%L] [%P]    Git three-way merge driver for .ifc by GlobalId and content, with sequential ID renumbering
              [--out F] [--resolve ours|theirs] [--json] [--max-bytes N] [--max-entities N]
    git-setup [--write] [--force] [--local|--global]  Print (or with --write, apply) Git .gitattributes & diff.ifc.command setup for .ifc files
              [--repo DIR] [--command CMD] [--attributes F] [--json]
    rekey     <table.csv|json> --lineage F --out F  Carry a table keyed on old element keys across a revision
    validate  <file.ifc> [--express] [--json]     Structural validation checks (--express: IFC EXPRESS schema rules; exit 2 when the file was not read completely)
              [--express]                         Run @ifc-lite/validate EXPRESS checks (WHERE, UNIQUE, INVERSE, global, header, duplicate IDs; exit 0 valid / 1 invalid / 2 unsupported, not-evaluated or error)
              [--verified] [--rattle-bin DIR]     Run the Rattle engine, whose checking libraries are proved, and attest the file's SHA-256. Exit 1: a confirmed error; 2: no confirmed error, but not fully checked (always so for IFC2X3 files without an error); 0: only a fully checked file. Its programs are a separate download for Linux x86-64 with AVX2: https://github.com/LTplus-AG/ifc-rattle/releases/tag/v0.3.0
              [--rattle-docker IMAGE]             Run them from your own Docker image (--network=none --read-only)
              [--rattle-verify-sums FILE]         Verify Rattle binaries and bundles against a pinned SHA256SUMS manifest before executing
              [--rattle-schema F.exp] [--fallback]  EXPRESS schema for IFC2X3 field checks; run the --express checks, not verified, when the engine is missing
    verify-receipt  <receipt.json> <file.ifc> [--json]  Check a signed receipt of certify.ifclite.dev against the IFC file (exit 0 genuine / 1 not genuine / 2 no answer)
              [--pubkey FILE|KEY]                 Trust this Ed25519 key or key set instead of fetching the published keys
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
    param     batch <definition.json> --package F [--rows ID,...] [--out F.ifcx] [--report F]  Rows of a data package for a parametric definition (ifcx-param) as products in IFCX files ("param --help")
              import-etim <catalogue.json> --definition F --profile F --package-version V --licence L --output-grant G [--out DIR]
              Import ETIM xChange V2.0 products as catalogue rows. Untested on real manufacturer data.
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
${HELP_EXAMPLES}${HELP_FOOTER}`;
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
  return formatCommandHelp(buildHelp(version), command);
}
