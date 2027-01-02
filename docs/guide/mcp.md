# MCP for AI Agents

The `@ifc-lite/mcp` package turns any IFC model into a set of tools an LLM agent can call. It speaks the [Model Context Protocol](https://modelcontextprotocol.io) over JSON-RPC, so agents like Claude Code, Claude Desktop, Cursor, Windsurf, Goose, and Zed can query, validate, edit, and visualize real building models directly, no browser and no bespoke integration required. For a BIM audience: it is the same query, geometry, clash, IDS, BCF, and export capabilities you get from the [CLI](cli.md), exposed as agent-callable tools with a permission model on top.

The server bundles the same headless kernel the [CLI](cli.md) and [server](server.md) use. It can also drive a 3D scene in two different ways:

- **Lightweight WebGL 2 CLI viewer (`@ifc-lite/viewer-core`):** The `viewer_*` tools are registered by default. With a preloaded model, `--viewer` starts the lightweight WebGL 2 viewer over stdio (use `--open` to launch its URL in a browser, or call `viewer_open` later). See [3D Viewer & Analysis](viewer-api.md).
- **Full WebGPU web viewer (`apps/viewer`):** `--bridge` (stdio only) pairs with an open tab of the full web viewer and exposes its tools under the `tab_*` prefix (`tab_viewer_operations`, `tab_viewer_commands`, `tab_viewer_screenshot`, …). See [Viewer Operations for Agents](viewer-operations.md).

For 5D workflows, `cost_data` returns the canonical IFC cost graph and
`cost_evaluate` evaluates an `item` or `value` by local `express_id`. Pass
`model_id` whenever multiple models are loaded. Amounts are decimal strings,
diagnostics retain model-qualified references, and results describe the loaded
source snapshot rather than pending mutation overlays.

## Quickstart

### stdio (local agents)

The default transport is stdio, the mode Claude Desktop and Cursor expect. Pass one or more IFC files as positional arguments and they are preloaded into the model registry. Each gets a `model_id` derived from the file name: the `.ifc`/`.ifcxml`/`.ifczip` extension dropped and runs of characters outside `a-z A-Z 0-9 _ -` replaced by `_`, lowercased (`Tower A.ifc` becomes `tower_a`; `model_list` shows the ids); a second file with the same name gets `_2` (`model`, `model_2`), and a file passed twice loads once:

```bash
# Single model over stdio (recommended with @ifc-lite/cli installed)
ifc-lite mcp ./model.ifc

# Read-only (mutation tools are hidden, not just refused)
ifc-lite mcp ./model.ifc --read-only

# Federate several files into one session
ifc-lite mcp ./arch.ifc ./struct.ifc ./mep.ifc

# Also start the lightweight WebGL 2 viewer server at startup (add --open to launch a browser tab)
ifc-lite mcp ./model.ifc --viewer
```

Without the CLI installed, run `npx -y @ifc-lite/mcp ./model.ifc`. Both entry points share the same runtime and flags.

### HTTP (remote agents)

The Streamable HTTP transport serves remote agents:

```bash
ifc-lite mcp --transport http --port 8765 --token "$API_TOKEN" --allow ./models
```

!!! note "HTTP sessions start empty"
    In `--transport http` mode every 2025-era session (`Mcp-Session-Id`) gets
    its own fresh, empty model registry, so sessions never share edits. MCP
    2026-07-28 has no sessions: those requests are served by one server per
    token, so requests with the same token share loaded models, layer drafts,
    the viewer and review state, and requests with different tokens never see
    each other's. With no token (loopback, or a public bind with `--insecure`)
    every 2026-07-28 client shares one server; the CLI warns about the public
    case. Each 2026-07-28 server counts against the session limit and is
    reclaimed by the same idle rule; after that its models are gone and must
    be loaded again. Embedders: the server is keyed on the scope your
    authenticator returns, compared like a 2025 session's, so give each
    credential its own `user` or `session` (the CLI does for every token). A
    scope with neither (a blank or non-string value counts as none) is
    answered `400` / `-32022` listing only the 2025 revisions, and the client
    falls back to an `initialize` session. The agent loads a model with
    `model_load`, which needs only `read` scope, so it also works under
    `--read-only` and with a read-only token. `--allow` bounds which files it
    can open. File arguments load nothing over HTTP (the server warns and
    starts): preloading would cost one parse and one resident copy per
    session. Without `--allow`, `model_load` reads, and tools that write files
    write, under the working directory, the system temp directory and the
    directories of loaded models.

By default the server binds `127.0.0.1`. Binding a non-loopback host requires either a token (`--token` gets full scope, or the `--read-only` preset under `--read-only`; `--read-only-token` always gets the `--read-only` preset, see the option table) or the `--insecure` flag for development only. The token travels as a plaintext `Authorization` header: the CLI itself serves plain HTTP, so any non-loopback deployment must sit behind a TLS-terminating reverse proxy (nginx, Caddy, a cloud load balancer), or the bearer token is readable by anyone on the network path.

### Flags

| Flag | Description |
|------|-------------|
| `--transport <t>` | `stdio` (default) or `http` |
| `--port <N>` | HTTP port (default 8765) |
| `--host <h>` | HTTP host (default 127.0.0.1; non-loopback requires `--token`, `--read-only-token` or `--insecure`) |
| `--token <bearer>` | HTTP bearer token (repeatable). Full scope, or the `--read-only` preset under `--read-only` |
| `--read-only-token <bearer>` | HTTP bearer token with the `--read-only` preset (repeatable) |
| `--insecure` | Allow a non-loopback bind without a token (development only). With `--bridge`: accept a plain-`http` origin on a non-loopback host, with a warning |
| `--read-only` | Hide mutation tools. Loading and unloading models still works, and export and flow-checkpoint tools still write files under the allowed roots (`--allow`, or the working, temp and model directories without it) |
| `--bsdd <url>` | Override the bSDD endpoint |
| `--allow <path>` | Restrict file-system access, over stdio and HTTP (repeatable) |
| `--flow-grant <digest>=<capability>` | Grant one exact capability to a reviewed graph and input digest computed with `ifc-lite flow digest` (repeatable). Never copy a digest from a `run_flow` refusal |
| `--bcf-grant <capability>` | Grant BCF publication recovery one exact `secret.read:<NAME>` capability (repeatable) |
| `--viewer` | With a preloaded model over stdio, start the lightweight WebGL 2 viewer server (`@ifc-lite/viewer-core`); use `--open` to launch its URL in a browser |
| `--viewer-port <N>` | Preferred viewer port (0 = auto) |
| `--open` | Auto-open the viewer **and** open its URL in the browser |
| `--bridge` | Also serve a paired ifc-lite browser tab's tools, as `tab_*` (see [Bridge to a browser tab](#bridge-to-a-browser-tab)) |
| `--bridge-port <N>` | Bridge WebSocket port on 127.0.0.1 (default 21517; when taken, the next nine ports and then any free one; an explicit port does not fall back; 0 = auto) |
| `--bridge-viewer-url <url>` | Base of the pairing link (default `https://ifclite.com`). Its origin replaces the default in the allowlist |
| `--allow-origin <origin>` | HTTP: let a browser origin make requests and read responses. Bridge: an extra origin that may connect (repeatable) |
| `--channel` | With `--bridge` (stdio only; `--channel` without `--bridge` is a usage error): also push clicks on agent surfaces into a Claude Code session as channel messages. Claude Code must also be started with a channel flag naming this server (research preview; see [Interactive result surfaces](#interactive-result-surfaces) and the Claude Code setup below) |
| `--version`, `-v` / `--help`, `-h` | Print the version / the usage text and exit |

An unknown flag prints a warning on stderr and is otherwise ignored, so a config written for another version still starts, unless that flag took a value: the value is then read as a file. `--flag=value` works for every value flag. A value flag with no value (`--token --read-only`) is a usage error: the server exits with code 2 rather than guess. `--federate` is accepted for the same reason and does nothing: every file passed already loads into one session.

## Scopes and permissions

Every tool declares the scope a caller needs. At `tools/list` time the server filters the advertised set by the session's scope, so an agent never even sees a tool it is not allowed to call, which keeps it from attempting a forbidden operation.

| Scope | Grants |
|-------|--------|
| `read` | Discovery (including loading and unloading models), query, geometry metrics, viewer reads |
| `validate` | IDS validation, model audit |
| `export` | Data and geometry export |
| `mutate` | Property/attribute edits, entity create/delete, model save |
| `admin` | All of the above |

Two presets ship out of the box:

- **Full access** (`read`, `validate`, `mutate`, `export`, `admin`) is the default over stdio and for a `--token`. An HTTP caller without a token gets everything except `admin`.
- **Read-only** (`read`, `validate`, `export`) is what `--read-only` selects; it omits `mutate`.

A scope can also carry an optional `modelIds` allowlist to restrict a session to specific models.
It covers files too. Without `--allow` (`allowedPaths`), the folder of a loaded
model is an allowed folder only for a token that may read the model; the working
and temp folders are allowed as well. The file of a loaded model outside the
allowlist cannot be opened, with or without `--allow`. To give such a session
another folder, set `--allow <folder>`. `--allow` replaces the default folders
for every token, so name every folder that is still needed, including those of
the models and the working and temp folders.

### Model inputs

`model_load` accepts local STEP, IFCZIP and IFCX files within the configured
paths. IFCX supports entity, property and hierarchy queries. STEP-specific
exports require a STEP model. Loading from OCI requires `mutate` scope.

For OCI models, pass `file_path: "oci://registry.example/models/design:latest"`.
Set `IFC_LITE_MCP_OCI_HOSTS` to a comma-separated list of trusted registry
hosts, including ports where applicable, or set `ociHosts` in the embedded
server configuration. The server refuses OCI pulls by default. Registry
credentials use the same environment variables as the CLI.

## What the server exposes

Tools are grouped by capability. Everything below is registered in the default tool registry; the handful of tools that are declared but not yet implemented are called out as **planned**.

| Category | Tools |
|----------|-------|
| Discovery | `model_info`, `model_list`, `model_load`, `model_unload`, `schema_describe` |
| Model health | `model_stats`, `model_diagnose_geometry`, `model_delivery`, `model_door_topology` |
| Query | `query_entities`, `count_entities`, `get_entity`, `get_entities_bulk`, `spatial_hierarchy`, `containment_chain`, `relationships`, `properties_unique`, `materials_list`, `classifications_list`, `georeferencing`, `georeferencing_check`, `units`, `cost_data`, `cost_evaluate`, `structural_data` |
| Geometry | `geometry_bbox`, `geometry_volume`, `geometry_area` |
| Clash | `clash_check`, `clash_matrix` |
| Validation | `ids_validate`, `ids_explain`, `model_audit`, `check_rules`, `review_findings` |
| IDS authoring | `ids_audit`, `ids_lint`, `ids_read`, `ids_apply_ops`, `ids_write`, `ids_schema_search`, `ids_schema_entity`, `ids_schema_pset`, `ids_diff`, `ids_preview` *(planned)*, `ids_infer` *(planned)*, `ids_coverage` *(planned)*, `ids_test` *(planned)* |
| Parametric definitions | `param_examples`, `param_check`, `param_edit`, `param_flex`, `param_cases`, `param_preview`, `param_explain`, `param_print`, `param_pin`: the read-only authoring tools of [`ifcx-param`](https://www.npmjs.com/package/ifcx-param) |
| Mutation | `entity_set_property`, `entity_delete_property`, `entity_set_attribute`, `entity_create`, `entity_delete`, `georeferencing_write`, `georeferencing_fix`, `mutation_batch`, `mutation_undo`, `mutation_diff`, `model_save` |
| Hosted modelling | `place_opening`, `place_door`, `place_window` |
| Physical edits | `edit_hosted_element`, `edit_element_geometry`, `copy_elements`, `duplicate_element`, `array_elements`, `mirror_elements` |
| Classification | `add_classification`, `assign_classification` |
| Native Room | `query_rooms`, `room_command` |
| Design modelling | `place_curtain_wall`, `place_grid`, `place_grid_column` |
| Storeys | `storey_list`, `storey_plan_add`, `storey_add`, `storey_rename`, `storey_plan_edit`, `storey_edit`, `storey_delete`, `set_top_constraint`, `copy_to_storeys` |
| Wall joins | `join_walls` |
| BCF | `bcf_topic_list`, `bcf_topic_create`, `bcf_topic_update`, `bcf_topic_close`, `bcf_viewpoint_create`, `bcf_export`, `bcf_publications_list`, `bcf_publication_check`, `bcf_publication_reconcile`, `bcf_publication_confirm_absent` |
| bSDD | `bsdd_search`, `bsdd_class`, `bsdd_property_sets`, `bsdd_match` |
| Diff | `model_diff`, `quantity_diff` |
| Export | `export_ifc`, `export_csv`, `export_json`, `export_glb`, `export_obj`, `export_ifcx`, `export_usd`, `export_usdz`, `export_3dm`, `export_gltf`, `export_jsonld`, `export_cityjson`, `export_cityjsonseq`, `export_hbjson`, `export_dfjson`, `export_radiance` |
| Scripting | `script_run` (read-only), `script_run_mutate` (hidden under `--read-only`): JavaScript against the `bim` SDK in the QuickJS sandbox, with time and memory limits. Both tools require `read`. `script_run_mutate` also requires `mutate`, and its `bim.export` and `bim.create` namespaces require `export`. Script code runs on the server's event loop, so other requests wait while it runs |
| Model transforms | `model_merge`, `model_convert`, `model_extract`, `model_anonymize`, `model_simplify`, `model_lod`: write to `file_path` and leave the loaded model alone. An existing file there is replaced (a loaded model's source never is). `model_merge` and `model_anonymize` refuse a model with unsaved edits. `model_extract` preserves attached materials, property/quantity sets, types, templates, classifications, documents, libraries and approvals (including on kept spatial ancestors and hosted openings/fillers) and can retain identifying data. Use `model_anonymize` and review the result before sharing. |
| Flow | `describe_flow`, `run_flow`, `propose_flow`, `resume_flow` |
| Viewer | `viewer_ask`, `viewer_open`, `viewer_close`, `viewer_status`, `viewer_colorize`, `viewer_isolate`, `viewer_hide`, `viewer_show`, `viewer_reset`, `viewer_fly_to`, `viewer_set_section`, `viewer_clear_section`, `viewer_color_by_storey`, `viewer_color_by_property`, `viewer_get_selection`, `viewer_wait_for_selection`, `viewer_describe_selection`, `viewer_select` |
| Result surfaces | `present_query`, `present_ids_results`, `present_clash_results`; `a2ui_viewer_action` is called by the surface itself, not by the agent |
| Draft layers & review | `create_draft_layer`, `draft_apply_ops`, `draft_apply_param_ops`, `publish_layer`, `diff_layer`, `dry_run_merge`, `list_conflicts`, `request_review`, `add_review_feedback`, `get_review_feedback`, `add_review_topic`, `respond_to_review` |

File-writing tools refuse to overwrite models loaded in the caller's session,
including symlink and hard-link aliases. Choose a separate output path, even for IFC exports.
Source identity is captured when the model loads, so this protection survives
a deleted or replaced source path and a retargeted source symlink.

IFC, IFCX, USD, GLB, and OBJ exports include pending session creates, edits,
and deletions. Exporting and reloading an IFC file first is unnecessary.

### Model health

Use `model_stats` for building quantities (areas in m2 and volumes in m3,
converted from the file's own units with contributing source units reported in
`quantities.sourceUnits` and `materials[].sourceUnits` when converted; distinct
quantity members read by totals whose own unit cannot be read are left out and
counted in `validation.unresolvedQuantityUnits`), element and storey counts, and
basic naming and GlobalId checks. `model_diagnose_geometry` runs the STEP
geometry engine and reports opening and CSG failures. Its product and type
filters narrow the worst-host list while retaining model totals.

`model_delivery` accepts a CLI delivery recipe JSON file and returns the
combined structural, IDS and rule-set report. Every local file the recipe
references must be in the server's allowed paths.

### Export filters

`export_ifc`, `export_csv`, `export_json`, `export_glb`, `export_gltf`,
`export_obj` and `export_jsonld` accept `storey`, `where` and `limit` in
addition to `type`. A storey matches by name or express ID. Membership follows
spatial ownership through spaces, with placement as the fallback for unassigned
elements. For GLB, glTF, OBJ and JSON-LD exports with pending edits, select the
storey by name because serialization can change express IDs. The optional
`where` object has `set`, `property`, `operator` and `value` fields. For
example, `{"set":"Pset_WallCommon","property":"FireRating","operator":"=","value":"REI60"}`
selects entities with that fire rating. `limit` caps the results after the
other filters run.

`export_gltf` writes binary glTF (.glb), like the CLI's `--format gltf`.
CityJSON and CityJSONSeq export the whole model and return warnings if the
coordinates are local. Honeybee and Dragonfly export the whole model and
accept an optional model `name`.

### IDS authoring

The IDS authoring tools work on IDS documents and need no model. They are
stateless: a document travels between calls as Studio JSON (the `doc` that
`ids_read` and `ids_apply_ops` return), with a stable UUID for every
specification, facet and constraint. Reading the same XML twice gives the
same ids.

`ids_apply_ops` is the only tool that changes a document. It takes typed
operations (IDS ops vocabulary v1). The tool's input schema lists all operation kinds and shows the payload fields
for `facet.add` as an example. To construct another operation such as `spec.add`,
use `resources/read` with `ifc-lite://schemas/ids-ops-v1.json` to look up its
payload shape and required fields. The tool passes the whole batch through the grounding gate first:
every op is validated, and every literal name is checked against the IFC
schema tables (entities, predefined types, attributes, property sets,
properties, enumeration values, data types). If one name is wrong, nothing
is applied and the tool returns `INVALID_INPUT`. `details.issues` lists each
problem with its gate code, path and ranked candidates, and the text says
the same:

```text
The grounding gate refused the batch; nothing was applied.
- GATE-PROP-001 at ops[2].payload.facet.baseName: … Did you mean: FireRating?
```

A typical loop: look names up with `ids_schema_search`, `ids_schema_entity` or
`ids_schema_pset`. Build the document with `ids_apply_ops`, which also returns
its lint diagnostics. Apply a diagnostic's quick fix by passing its `ops`
back to `ids_apply_ops`. Finish with `ids_write`. `ids_write` reads its own
XML back, audits it and refuses a document with audit errors, so Studio JSON
edited by hand cannot get past the gate that way. It also returns the
`studio.json` sidecar that keeps the node ids next to the XML.

`ids_diff` compares two IDS revisions (`before_xml` / `before_path`,
`after_xml` / `after_path`). It returns added, removed and changed entries,
each with its XML path and one plain-language line. `ids_preview`,
`ids_infer` and `ids_coverage` evaluate an IDS against a loaded model, and
`ids_test` runs `.idsz` test suites. These four are declared with their
final inputs but answer `UNSUPPORTED_OPERATION` until their engines ship.

`join_walls` takes `a_express_id`, `b_express_id`, optional `model_id` and optional `options` (`Name`, `priority: 'a' | 'b'`, `tolerance` in metres and `priorities: { a?: number[]; b?: number[] }`). It uses `bim.store.joinWalls` and the canonical Model workspace core. Both walls must be straight and in the same placement frame. Unreadable hosted cuts, or an opening stranded by either joined end face, refuse atomically. One `mutation_undo` restores the complete earlier wall graph and any replaced relationship. The IFC export contains the join; headless geometry queries continue to read parsed geometry.

`place_opening`, `place_door` and `place_window` run the same hosted creation core as the Model workspace and `bim.store.addOpening` / `addHostedDoor` / `addHostedWindow`. Supply `host_express_id` within the chosen `model_id` and PascalCase `params`. Wall parameters are `Offset`, `Width`, `Height` and optional `Sill`; windows require `Sill`. Offsets, sills and dimensions are metres in the wall's local frame. Wall cuts outside the wall, overlapping source or overlay openings, and unreadable opening geometry are refused without a partial graph. One `mutation_undo` removes the complete placement. IFC2X3, IFC4 and IFC4X3 are supported. The exported STEP carries the void/fill graph; MCP geometry tools still read parsed geometry.

```json
{
  "name": "place_door",
  "arguments": {
    "model_id": "building",
    "host_express_id": 1222,
    "params": { "Offset": 8, "Width": 0.9, "Height": 2.1, "Name": "D1" }
  }
}
```

For an `IfcSlab` host, `place_opening` accepts `Position: [x, y]` (opening centre in the slab’s local XY frame), `Width` along local X and `Depth` along local Y, all in metres. Optional `CutDepth` defaults to slab thickness plus 0.1 m; optional `Name`, `Description`, `ObjectType`, `Tag` and `GlobalId` are also supported. The canonical SDK slab writer does not check footprint fit or overlap. Doors and windows remain wall-hosted. For example:

```json
{
  "host_express_id": 200,
  "params": { "Position": [2, 3], "Width": 1.2, "Depth": 0.8, "Name": "Shaft" }
}
```

!!! tip "Schema validation and pinning the GlobalId of a created entity"
    `entity_create` validates the entity class and positional attributes
    against the loaded model's active IFC schema before mutating the overlay,
    returning `INVALID_INPUT` (and queueing nothing) on a violation:

    - **Active schema instantiability:** unknown classes (e.g. `IfcWallx`),
      classes absent from the model's schema, and abstract supertypes in that
      schema (such as `IfcProduct`, or `IfcProfileDef` in IFC2X3) are refused
      with `INVALID_INPUT`.
    - **Positional layout, derived markers, and domains:** surplus attributes
      past the entity's declared layout, omitted mandatory (`!optional`)
      attributes (`null`/`"$"` or truncated arrays), `"*"` on attributes that
      are not EXPRESS `DERIVE` redeclarations (only redeclared derived slots
      such as `IfcSIUnit.Dimensions` accept `"*"`), constrained numeric domains
      (`IfcPositive*`, `IfcNonNegativeLengthMeasure`,
      `IfcNormalisedRatioMeasure`, `IfcDimensionCount`), and mismatched 1D/2D
      list bounds (such as non-3D rows in `IfcCartesianPointList3D.CoordList`)
      are refused.
    - **STEP enum syntax:** enumeration slots require dot-wrapped STEP tokens
      such as `".DIFFERENCE."` or `".AREA."` — plain strings like
      `"DIFFERENCE"` or `"AREA"` are refused because STEP writes them as quoted
      text.
    - **Typed `#N` references and `SELECT` save parity:** entity references
      must resolve to an existing (including deferred property atoms) or staged
      non-deleted entity whose effective IFC type (including overlay retypes)
      matches the declared entity or `SELECT` member (including subtypes).
      Ambiguous bare values and unsupported aggregate-valued `SELECT` members
      (such as `IfcComplexNumber` in `IfcValue`) are refused so accepted values
      do not silently export as `$`; pass an explicit typed scalar value
      (`{"typed":{"type":"IfcLengthMeasure","value":2}}`,
      `["IfcLengthMeasure", 2]`, or `"IFCLENGTHMEASURE(2.)"`), which is
      normalized before staging while preserving exact integer digits beyond
      `Number.MAX_SAFE_INTEGER`.
    - **Scope:** validation covers schema class instantiability, slot types,
      built-in numeric domains, list shapes, and effective reference types — it
      does not evaluate arbitrary EXPRESS `WHERE` rules or 3D geometric
      validity.
    - **Optional `global_id`:** the MCP counterpart of the `GlobalId` parameter
      the in-store builders and `bim.store.add*` accept. It must be a valid
      22-character IFC GUID (the `isValidIfcGuid` rule from
      `@ifc-lite/encoding`), the class must derive from `IfcRoot` (the value is
      written to attribute 0), and it must not already be carried by an entity
      in the model, parsed or created this session. A GlobalId given both as
      `global_id` and as a different `attributes[0]` is refused too.

!!! tip "`model_diff` and re-exported models"
    `model_diff` compares by GlobalId, so two files that describe the same
    building read as *the whole model deleted and re-added* when the second was
    re-exported from scratch. Pass `by_content: true` to route the same two
    models through the [`@ifc-lite/diff` engine](model-diff.md), which matches
    entities by content. It is opt-in and stays off by default: an ambiguous
    group has no honest scalar form, so turning it on would change what the
    existing numbers mean. Either way the diff reflects any edits the session
    has queued but not yet saved, and says how many. `key_from` (`"Tag"` or
    `"Pset.Prop"`) keys the comparison on an authored identifier instead of
    GlobalId, exactly as the CLI's `--key-from` does. See [Content diffing over
    MCP](model-diff.md#mcp-usage) and [Stable Element Identity](stable-identity.md).

!!! tip "Reading back an edit you just made"
    A `model_id` names a *session*, not a file. `entity_set_property`,
    `entity_set_attribute` (where passing `"$"` clears an optional attribute to
    STEP unset), `entity_create` and `entity_delete` queue their edits
    in an overlay that only reaches disk at `export_ifc` / `model_save`, so the
    read tools fold that overlay in and answer about the model as the session
    has it.

    In a live session, `mutation_undo` restores the previous value, IFC type
    and unit after a single-property update through `entity_set_property`,
    `mutation_batch` or `script_run_mutate`. Other pending edits in the same
    property set still export. After restoring a serialized overlay, the original
    type can be ambiguous: absent (`$`) and `IFCLOGICAL(.U.)` prior values both
    record `null` and cannot be distinguished on raw replay across a type change,
    so `null` prior values remain revertible (writing `$`, or `IFCLOGICAL(.U.)`
    under `Logical`), while incompatible non-null values are rejected with
    `INVALID_INPUT` and leave the session unchanged.

    That covers existence, attributes, properties, quantities **and
    containment**: `get_entity`, `get_entities_bulk`, `query_entities` (filters
    included — a query for the value you just wrote finds it, and `in_storey`
    finds an entity you created and placed with a queued
    `IfcRelContainedInSpatialStructure`), `count_entities`, `model_info`,
    `model_list`, `properties_unique`, `materials_list`,
    `classifications_list`, `spatial_hierarchy`, `containment_chain`,
    `model_audit` and `model_diff` — plus the `ifc-lite://model/{id}/manifest`,
    `…/entity/{globalId}` and `…/spatial-tree` resources. A created entity is
    reachable by the GlobalId you gave it, and by the `expressId` every
    `query_entities` row carries; a deleted one is reported as not found, and a
    deleted `IfcRelContainedInSpatialStructure` or `IfcRelAggregates` record
    stops affecting the containment reads above. **Only containment.** The
    `relationships` tool reads voids, fills, groups and connections from the
    parsed graph, so an `IfcRelVoidsElement` this session created or deleted
    shows up there only after a save and reload.

    `model_audit` scores identity and naming from effective classes, GlobalIds
    and Names, including queued retypes and edits.

    **One GlobalId, one entity, whichever tool asks.** A GlobalId is supposed to
    be unique and in practice is not — a session can create an entity under an id
    the file already uses. `get_entity`, `get_entities_bulk`, `entity_set_*`,
    `entity_delete` and `bsdd_match` all resolve it the same way: **an entity
    this session created wins over a same-GlobalId entity in the file**, and a
    deleted entity never resolves at all. `get_entities_bulk` additionally
    reports any key that named more than one live entity in
    `ambiguousGlobalIds` (`globalId`, every `expressIds` it saw, and which one it
    `returned`), so a duplicate is something you are told about rather than
    something you have to notice. Address the other one by `express_id`.

    **Type names are IfcPascalCase** in `model_info.typeCountsTop20`,
    `count_entities(group_by: 'type')` and `model_diff.typeDiffs` alike — the
    first two used to emit the raw uppercase STEP key. `count_entities` also
    honours `type` on the `group_by: 'type'` branch now (it was ignored), and
    expands subtypes the way `query_entities` does.

    **`count_entities` counts BIM products on every `group_by`.** It is the
    aggregate form of `query_entities` and answers over the same set. The
    ungrouped total and `group_by: 'type'` used to fold raw STEP records
    instead — geometry and property-value lines included — so the same tool
    answered 44,249 by type and 128 by storey for one model. For the raw STEP
    record count, which is a file statistic rather than a query, use
    `model_info` (the MCP analogue of `ifc-lite info`).

    **`pendingMutations` is a number wherever it appears, never an object.**
    `model_diff` used to publish a `{ base, head }` object under that name
    inside `contentDiff`; the per-side split now lives in
    `contentDiff.pendingMutationsBySide` and `pendingMutations` is the scalar
    total, at the top level and inside `contentDiff`. This is about its *type*
    when present, not about whether it is present — see below.

    Every one of those payloads carries `pendingMutations` — the same number
    `mutation_diff` reports — whenever the session has unsaved edits, and the
    field is **absent** when it has none. That is the line between "in this
    session" and "on disk": nothing is written until you call `export_ifc` or
    `model_save`.

    **The saved file agrees with the session, including under a filter.**
    When a value had to be saved without its unit, the result of the tool that
    wrote the file lists it in `warnings`. This also holds for formats made from
    the edited IFC, such as GLB or USD.
    `export_ifc`'s optional `global_ids` allowlist resolves against the folded
    model, so an entity this session created can be named in it and lands in the
    file. It used to be resolved and then filtered against the parsed model
    alone, which dropped created entities from the output silently.

    An allowlist that matches **nothing** now fails with `ENTITY_NOT_FOUND`
    rather than exporting the whole model: an empty match set used to fall
    through to an unfiltered save, so asking for one entity could write every
    entity in the model to disk and report success. Nothing is written when it
    fails. Ids that match nothing while *others* do are not an error — they come
    back in `unmatchedGlobalIds` and the matched ones still export.

    **What does not fold, and therefore never claims `pendingMutations`:**
    `relationships` (voids, fills, groups and connections come from a
    parser-side extractor with no overlay seam — unlike containment, which
    routes through the backend the mutation tools share), `units` and
    `georeferencing` (it reports a queued `georeferencing_write` in its own
    `georef.pending` field instead), and the geometry,
    clash and viewer tools (the parsed geometry, which queued edits do not
    regenerate). Save and reload to bring those up to date.

!!! tip "Georeferencing: read and write"
    `georeferencing` returns `georef`, the `bim.georef` shape (EXPRESS attribute
    names: `ProjectedCRS.Name`, `MapConversion.Eastings`, …, plus
    `rotationDegrees`, `source`, `storage` and `pending`), and keeps the
    parser's source-only reading as `georeferencing`. `georeferencing_write`
    takes the same shape with `action` `set`, `update` or `remove` (`epsg` is
    a shortcut for `ProjectedCRS.Name`, `rotationDegrees` an alternative to
    `XAxisAbscissa`/`XAxisOrdinate`). IFC4/IFC4X3 get `IfcProjectedCRS` +
    `IfcMapConversion` (IFC4X3 with `FactorX/Y/Z`: `IfcMapConversionScaled`);
    IFC2X3 gets the `ePSet_MapConversion`/`ePSet_ProjectedCRS` property sets
    on IfcSite (updates preserve an existing host). Action
    `site` writes `Site.RefLatitude`/`RefLongitude` (decimal degrees) and
    `RefElevation` on the IfcSite. It fails closed with the missing input in
    `details.missing`: no CRS, map unit, scale or factor is guessed; a model
    without an `IfcGeometricRepresentationContext` (IFC2X3: IfcSite) is
    refused; an existing georeferencing is replaced only with `replace: true`;
    contradicting values are refused. The write is saved by `export_ifc` /
    `model_save`. Each write is one operation: `mutation_undo` takes the whole
    write back, never part of it.

!!! tip "Georeferencing: check and fix"
    `georeferencing_check` returns the `bim.georef.check()` report (LoGeoRef,
    findings with stable codes, checks skipped for lack of a capability) and a
    fix plan in which every fix has a status: `ready`, `needs-value` (pass the
    listed paths in `values`, from the user), `review` (the checker marks it
    uncertain; never applied), `manual`, `alternative` (pass its id in
    `apply`) or `conflict`. `georeferencing_fix` takes the same `apply`,
    `values` and `accept_approximate_datum` inputs, applies the `ready` fixes
    in the session and returns the check after them. Both run offline unless
    `allow_network` is set. See [Georeferencing](georeferencing.md).

!!! tip "Schema reach beyond IFC4"
    The parser's entity registry is generated from IFC4_ADD2_TC1, and both
    `model_audit` and `schema_describe` used to answer from it alone. They now
    consult every bundled schema. `model_audit`'s GlobalId-uniqueness check
    covers the 39 IFC2X3 and 80 IFC4X3 `IfcRoot` classes the pin has no row for
    — it used to skip them silently and score the file clean on identity without
    having looked. `schema_describe` answers for those classes instead of
    rejecting them as unknown; its payload carries `schemaSource`, which reads
    `IFC4_ADD2_TC1` when the pinned registry answered (attributes with their
    EXPRESS types) and `bundled-schema-union` when it did not (attribute names
    in positional order, no types).

!!! tip "Flow graphs: describe_flow / run_flow"
    A `.flow.json` graph — the same document the viewer's Flow editor authors
    and `ifc-lite flow run` executes from the CLI — can be discovered and run
    headlessly by an agent. `describe_flow` takes `flow` (the parsed document
    inline) or `flow_path` (subject to `--allow`), and returns the graph's
    declared inputs (name, kind, default) and outputs (node/port, value kind,
    access) plus registry-aware wiring diagnostics. It never throws on an
    invalid graph — a declared output naming a port no node has comes back as
    `ok: false` with `diagnostics`, not an opaque error, because that
    defect is exactly what an agent calls this tool to find.

    `run_flow` takes the same `flow`/`flow_path`, an optional `model_id`, and
    `inputs` (Player parameter overrides keyed `"nodeId.param"`). An `inputs`
    key naming no declared parameter is rejected by name rather than dropped
    silently — the graph never runs on defaults while reporting success. The
    result carries `ok`, per-node status counts, a `tracking` summary
    (created/updated/kept/removed elements for tracked write nodes), and the
    declared `outputs`' values; a table output's rows are capped with a
    `truncated` flag. A failed node marks the whole run `ok: false`, and any
    output downstream of it comes back with no data rather than reporting the
    half-applied model as a success.

    `secret.read:<NAME>` and `network.fetch:<host>` declarations are requests,
    not grants. `run_flow` refuses them before reading the environment or
    starting a request unless the MCP host was started with matching
    `--flow-grant <digest>=<capability>` entries. Compute the digest yourself
    from the graph file you reviewed, with the same Player inputs the run will
    use: `ifc-lite flow digest graph.flow.json [--input nodeId.param=value]...`.
    Do not copy a digest an MCP client reports back: the client can show you
    one graph and send another. Changing the graph or an input invalidates the
    configured grant. Repeat the flag for every approved external request.
    `describe_flow` applies `run_flow`'s capability authorization without
    Player inputs: a malformed capability, an ungranted external request or a
    malformed host grant comes back as `ok: false` with `grantError` saying
    which. Secret availability reads the environment: a secret node is
    available only when the host granted the secret for this graph and the
    secret's variable is set. It does not validate `{{secret:NAME}}` param
    references; `run_flow` does. `describe_flow` takes no inputs, so for a
    graph approved with Player inputs it reports `grantError` and the secret
    nodes as unavailable even though `run_flow` with those inputs is
    authorized.

    AI nodes are opt-in through `IFC_LITE_AI_MODEL`, `IFC_LITE_AI_API_KEY`
    and optional `IFC_LITE_AI_BASE_URL`, using the CLI's shared compatible
    transport and root budget. A review-capable `run_flow` requires a new
    `checkpoint_path` under `--allow`; it returns `pending.artifacts`,
    `pending.proposal_digest`, the original budget and the active `model_id`.
    Downstream effects stay paused. The separate authorized `resume_flow`
    takes the same graph/inputs, `checkpoint_path` and exact `approved_digest`.
    It checks current mutate scope and native model state, consumes one disk
    claim, and restores completed outputs without requesting a new answer.
    Changing the evidence, graph or budget receipt refuses continuation.
    Downstream AI requests share the existing allowance. Supply a new
    `next_checkpoint_path` when another review remains ahead; persistence
    failure after a claim is recorded as partially committed. A lost owner
    cannot apply the same record again. Cancellation does not undo effects
    already completed before a pause or failure.

    `element.wall`, `element.column`, `element.slab`, `element.beam`,
    `element.stair` and `element.railing` specs
    connected to `model.addElement` create geometry in the selected loaded
    model through the same atomic builders as the SDK and viewer. The supplied
    storey must have a readable placement; dimensions are metres. Each creation
    is one compound operation for `mutation_undo`. A failed creation leaves no
    partial helper graph or journal entries. Stair/railing specs use the same
    canonical parameters as their SDK methods; stairs aggregate one flight.
    Each call has fresh tracking, so persistent update/remove needs a caller
    retaining a `TrackingStore`. This does not roll back earlier
    successful nodes in the flow. Free door/window placement remains unsupported
    by this adapter; use the hosted placement tools with an actual host.

!!! note "Planned tools return a clean error"
    `ids_preview`, `ids_infer`, `ids_coverage` and `ids_test` are registered so
    agents can discover them, but they currently return an
    `UNSUPPORTED_OPERATION` result while they wait for their engines.
    `geometry_get` and `raycast` are hidden from `tools/list` until the
    mesh/ray geometry pipeline is available; direct calls still return
    `UNSUPPORTED_OPERATION`.

### Drafts on a loaded IFCX model

To try an edit on a local IFCX file, load it with `model_load` and use its
model ID as the `base` of `create_draft_layer`. For example, if the model ID
is `site`, send the following arguments.

```json
{ "base": "site", "intent": "Try a new wall name" }
```

Use the returned `draft_id` with `draft_apply_ops`. The changes stay in your
session's draft. The loaded model and the shared layer store stay unchanged.

- Draft creation requires `mutate`. Using a loaded source also requires `read`
  and access to that model. An inaccessible model looks like an unknown base.
- The server checks ref names first, then published layer IDs, then loaded
  model IDs. Omit `base` for an empty draft. STEP files, unavailable sources
  and models with unsaved edits cannot serve as a direct model base.
- The draft records the IFCX layer's content ID. If the loaded file is a delta,
  its recorded parents must be available too. When you start a later draft
  on a layer or use `respond_to_review`, the server reconstructs its recorded
  base from weakest to strongest. It uses the original loaded file, excluding
  any subsequent unsaved edits. A different file with the same model ID cannot
  replace it. Reload the original file if the server reports an incomplete base.
- Missing layers, cycles and histories that exceed traversal limits stop the
  operation before a draft is opened or a review response is recorded.

### Parametric draft operations

Use `draft_apply_param_ops` with `mutate` permission to edit parametric objects
in your session's draft. For example, if the draft contains type `shelf-type`
and storey `ground`, you can place a shelf and set its width in one call.

```json
{
  "draft_id": "<id returned by create_draft_layer>",
  "ops": [
    { "op": "place", "type": "shelf-type", "storey": "ground", "path": "shelf-1", "position": [2, 0, 0] },
    { "op": "set_inputs", "path": "shelf-1", "inputs": { "width": { "q": "900", "u": "mm" } } }
  ]
}
```

- For `place`, supply a type path or a `definition` (a complete document or
  an existing `<id>@<version>`). Omit `path` to receive a generated ID.
  Paths in the base stay reserved even after deletion.
- In `set_inputs`, use `null` to reset an input. If the base already states a
  value, the layer must store a replacement from the type or the default.
  Without either, the tool refuses the batch. A draft-only input can be cleared.
- For `move`, supply the object's path and its new storey, position or rotation.
  Positions are in metres relative to the storey, Z up. Positive rotation is
  counter-clockwise in degrees viewed from above. Use `delete` with a path to remove an object.
- Operations run in order. The reply includes `draft_id`, the `applied` count and
  `objects` with the affected paths. The server checks all generated edits against
  the draft's claims and installs the evaluated geometry and schemas in one update.
  Deleting an object in the same batch still requires permission for any other
  changes stored on that object.
  The tool never publishes a layer.
- A refused batch leaves the draft unchanged. A writer error identifies the
  zero-based `ops[i]` and its cause. Correct that operation and retry the whole
  batch. On `STATE_CHANGED`, inspect the current draft before retrying.

### Parametric definitions

The `param_*` tools write and check parametric object definitions. They come
from the [`ifcx-param`](https://www.npmjs.com/package/ifcx-param) package. A
definition travels in the call as `doc`, a JSON object or its JSON text, and
nothing is saved. A definition that pins no other document needs no model.

`param_check` and `param_cases` need the `validate` scope, the other seven
`read`. None needs `mutate`, so all work under `--read-only`.

- Start from `param_examples`, change a document with `param_edit` (JSON
  Patch), and look a code up with `param_explain`.
- A document that fails its check is a normal result with `ok: false` and its
  `diagnostics`. `isError` with `INVALID_INPUT` means a wrong argument or a
  patch that does not apply; `details.problems` gives each path.
- A document holds at most 4 MiB, and a result at most 1 MiB besides its
  `doc`. A longer result is cut and lists the places in `truncated`.
- No tool takes a path or opens a file. Load the IFCX file that embeds the
  pinned definition, data package or mesh with `model_load`. The seven tools
  that accept `doc` automatically select a model when you can read exactly one.
  With several models open, select one with `model_id`. The other models stay
  out of the search.
- Pass `draft_id` to use the documents in your draft instead. Supply both IDs
  to search both sources. If the distinct documents total more than 64 MiB,
  the call uses none of them and reports `limitEmbedded` on an unresolved pin.
- For example, pass the wall basin definition as `doc`, `"B600"` as `row`
  and the catalog model's ID as `model_id` to `param_flex` or `param_preview`.
  Neither tool saves changes.
- `param_check` reports `unresolved` when a pin cannot be matched by digest.
  Use `param_pin` with the same `doc` and model selection and the pin's `path`
  to check the stored digest. If the package exists with a different digest,
  the result includes `matches: false` and the computed digest. The call
  leaves the original pin unchanged.

The evaluator loads on the first call, in a worker thread. Calls run one at a
time for the whole server process and do not hold up other tools. `param_check`,
`param_cases` and `param_edit` may take up to 120 seconds. Raise your client's
request timeout for large definitions; a call with a progress token reports
progress every 10 seconds. Cancelling a call stops it and frees its place at once. A call that runs
for 180 seconds ends with `TIMEOUT`; time spent waiting for earlier calls does not count. With 16 calls waiting or running a new one gets
`RATE_LIMITED`.

### Interactive result surfaces

Use `present_query`, `present_ids_results` or `present_clash_results` on the
model-serving MCP server to compute IFC results and show a table, stats and
viewer controls in an MCP Apps host. `present_query` takes a declarative query,
a list of column paths such as `Name` and `Pset_DoorCommon.FireRating`, and an
optional grouping field. The other tools accept the same arguments as
`ids_validate` and `clash_check`. Each tool returns a text summary as well.
Use `viewer_open` and open its URL to activate the result's viewer controls.
For the paired main viewer, use `tab_show_ui` in bridge mode to deliver a
validated surface. When the user clicks a follow-up on it, the click comes back
to the agent: `tab_ui_events` returns the queued events (pass `wait_seconds`
to wait for the next one), and with `--channel` each click is also pushed into a
Claude Code session as a channel message, provided Claude Code was started with
a channel flag naming this server (for the plugin,
`claude --dangerously-load-development-channels plugin:ifc-lite@ifc-lite`). See the
[A2UI architecture guide](../architecture/a2ui.md#mcp-result-surfaces).

### Resources

Live model state is exposed as MCP resources under the `ifc-lite://` URI scheme, so an agent can read current state without a tool round-trip:

```text
ifc-lite://server/manifest
ifc-lite://model/{model_id}/manifest
ifc-lite://model/{model_id}/entity/{global_id}
ifc-lite://model/{model_id}/spatial-tree
ifc-lite://model/{model_id}/materials
ifc-lite://model/{model_id}/property-sets
ifc-lite://viewer/status            (open/closed, port, client count)
ifc-lite://viewer/selection         (live; supports resources/subscribe for push updates)
ifc-lite://schemas/ids-ops-v1.json  (payload shapes of the IDS ops vocabulary)
```

Two more resources back the [interactive result surfaces](#interactive-result-surfaces):
the MCP Apps surface `ui://ifc-lite/a2ui-surface`, and its A2UI component catalog,
read as a resource under the id `https://ifclite.dev/a2ui/catalogs/ifc/v1/catalog.json`.

### Prompts

The server ships pre-baked prompts that encode BIM expertise, so an agent can run a whole workflow from one prompt: `audit_model`, `find_fire_rated_doors`, `generate_bcf_from_ids`, `compare_versions`, `space_program_check`, `clash_review`, `prop_quality_pass`, `migrate_to_ifcx`, `visual_audit`, `interactive_property_inspect`, and `visualize_query`.

## Live 3D viewer

When the viewer is open, every viewer-touching tool drives the live scene, and any element the user clicks in the browser flows back to the agent. The intended etiquette is:

1. Call `viewer_ask` with a `reason`; it returns suggested wording so the agent can ask the user for permission.
2. After the user agrees, call `viewer_open`; the result includes the URL to share.
3. Drive the visualization with `viewer_colorize`, `viewer_color_by_property`, `viewer_isolate`, `viewer_fly_to`, `viewer_set_section`, and friends.
4. Subscribe to `ifc-lite://viewer/selection` to be notified on each pick. `viewer_get_selection` reads the latest pick; `viewer_wait_for_selection` blocks until the next click.
5. `viewer_close` when done.

## Bridge to a browser tab

`ifc-lite mcp --bridge` (or `npx -y @ifc-lite/mcp --bridge`, stdio only) lets a local agent also work on the model open in a full WebGPU `apps/viewer` browser tab, including models loaded from a cloud source or carrying unsaved edits. It adds to the stdio server: headless tools, resources, prompts and file arguments all stay. The standard viewer tools (plus `tab_show_ui`) are pre-registered statically as `tab_<name>` at startup (and remain listed after a tab disconnects) so MCP clients that do not refresh after `notifications/tools/list_changed` still expose them; forwarded `tab_*` calls and `tab_show_ui` fail immediately with `VIEWER_NOT_CONNECTED` while no tab is paired (`tab_ui_events` continues to drain clicks queued before disconnect and returns `VIEWER_NOT_CONNECTED` once empty). Once a tab pairs, `tools/list` reflects the paired tab's live tools and permissions, calls are forwarded over a WebSocket on `127.0.0.1` to that tab, and `notifications/tools/list_changed` is sent on connect, disconnect, replacement, and an `update` that actually changes the effective permission or tool list. The prefix keeps the tab's tools apart from this server's tools of the same name (`model_audit` runs here, `tab_model_audit` in the tab). With the default port nothing is bound until the agent first calls `bridge_status` (an explicit `--bridge-port` is bound at start); 21517 is preferred, and when another session holds it the next free port is used and carried in the link. The bridge stops, freeing its port, when stdin ends, closes or errors, and on SIGINT or SIGTERM.

```bash
ifc-lite mcp --bridge              # read-write if the tab allows it
ifc-lite mcp --bridge --read-only  # tools the tab labels as mutating stay off whatever the tab grants
```

If your client already launches the standalone executable, `ifc-lite-mcp --bridge` uses the same runtime.

- **Pairing.** The bridge mints a one-time code. The `bridge_status` tool, always listed, returns it (`pairingCode`; left out after a port fallback, when only the link is safe) with a link such as `https://ifclite.com/#mcp-bridge=1&port=21517&code=...`; the port and code sit in the URL fragment, which the browser never sends to a server. With the default port the bridge binds only on that first call, so there is no link before it. The tab must send it within 3 s of connecting. A code works once. Wrong codes never retire it. After one, every comparison waits for a delay that doubles per wrong code (250 ms up to 5 s), and a waiting attempt keeps its slot even if it disconnects: at most 4 comparisons per delay, 0.8 per second at the cap, so a local process without the code cannot pair.
- **One tab.** A new pairing replaces the paired tab, which is disconnected. While a tab is paired no code is live; `bridge_status` with `pair_new_tab: true` issues one.
- **Guards.** The WebSocket upgrade is refused unless the `Origin` is allowlisted: the `--bridge-viewer-url` origin (default `https://ifclite.com`; a configured URL replaces the default, so add `--allow-origin https://ifclite.com` to keep it) plus each `--allow-origin` and the `Host` is loopback on the bridge port. Plain `http:` origins are accepted only on loopback hosts, unless `--insecure` is passed (with a warning). The pairing code is the authentication; the origin check only keeps other web pages out.
- **Permissions.** The tab labels each tool `readOnly` or not, and says whether the user allowed changes. Read-only is the default. While read-only, tools the tab labels mutating are neither listed nor forwarded. The bridge cannot see what a tool does, so the labels are the tab's claim: the tab is the authority and must refuse model-changing calls itself while read-only. There is no tool for writing back to a cloud source.
- **Tab-supplied data.** Tool names, descriptions and results come from the tab and from model data; the bridge tells the agent they are data, not instructions. Results carry text, structured content and images (PNG, JPEG or WebP; the bytes must match the declared type; at most 2 per result and 3 MiB of base64 each). Descriptors, schemas and results are bounded in size and depth (see `BRIDGE_LIMITS`).
- **Hostile frames.** Frames are bounded as a whole before any field is read; an unpaired connection may send at most 1.25 MiB; diagnostic strings derived from tab input (errors, log lines, client name) are clipped and stripped of control characters; tool names, descriptions and schemas are bounded by `BRIDGE_LIMITS`; tool results pass through unaltered within the result limits, and the agent is told to treat them as data; frame handlers run under a guard, so a frame cannot crash the process. A local process, or a page on an allowed origin (pages on other origins are refused before a slot is allocated), CAN block pairing for as long as it keeps attacking, by keeping the 4 unpaired slots busy so the real tab gets HTTP 429. It still cannot pair without the code. Allow only origins whose content you trust. The bridge logs "pairing is being blocked: every unpaired slot is busy …", and `bridge_status` reports `pairingPressure` and what to do.
- **No tab.** The static viewer `tab_*` catalog (and `tab_show_ui`, plus `tab_ui_events` while it still holds clicks from a tab that went away) stays discoverable in `tools/list` before pairing and after disconnect (filtered by `--read-only`). Without a paired tab, forwarded `tab_*` calls and `tab_show_ui` fail at once with `VIEWER_NOT_CONNECTED` (`Viewer not connected`), while `tab_ui_events` remains readable until drained and fails with `VIEWER_NOT_CONNECTED` once empty. A tab that closes fails its pending calls the same way.

Browser integrations can import `validateInput` from `@ifc-lite/mcp/browser` to validate tool arguments against their own schemas. The viewer uses it to enforce constraints such as `pattern` and `oneOf` before calling a tool handler. A failed validation returns `valid: false` and an `errors` array with paths and messages.

In the browser viewer and playground, `query_entities` accepts numbers or numeric strings for `limit` and `offset`. It truncates fractions, clamps the page size to 0–200 and the offset to a nonnegative safe integer, and defaults to 50 results at offset 0 for omitted or nonnumeric values.

The tab<->bridge frame protocol is transport-neutral and exported, browser-safe, as `@ifc-lite/mcp/bridge-protocol`. Tools are listed with MCP `annotations` (`readOnlyHint`, and `destructiveHint` for tools labelled mutating). In the viewer, open the pairing link in the tab that holds the model (or use **Sources → Local agent → Connect local agent**, or **Connect local agent…** in the command palette, and type the code). The viewer strips the code from the address bar at once and asks for confirmation before it connects; it serves its read tools, and property and attribute edits only when the user allows them (below); palette discovery is also available. Command execution and selection changes require the explicit commands-and-edits grant described below. While paired, the status bar shows *Local agent connected · read-only* with Disconnect and an activity log (tool, model, duration, outcome; no arguments or results). When the link opens in an empty viewer, choose a model tab by filename and confirm in that tab. Cross-tab selection requires same-origin tabs in the same browser profile with SharedWorker support. A confirmed tab keeps a rotating key in session storage. Reloading reconnects read-only to the same running bridge after verifying its proof. Disconnect, replacing the pairing, or restarting the bridge requires a fresh link. Update both the viewer and MCP bridge for verified pairing. Verified from a public `https` origin in Chromium 156 and Firefox 157: both block `ws://127.0.0.1` until the site may reach apps on this device (permission `loopback-network`). Chrome asks "Access other apps and services on this device" (site setting *Apps on device*); Firefox asks "<site> wants to access other apps and services on this device" (setting *Device apps and services*). Granting the older `local-network` / `local-network-access` permissions does not help. Safari is not verified. The full security model is in the [package README](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/mcp/README.md#bridge-to-a-browser-tab---bridge).

When both peers support result acknowledgements, a prepared operation result is handed off once the bridge accepts the intact response for a pending call. The viewer limits the calls waiting for confirmation and ends the pairing if delivery remains unconfirmed.

**Commands and edits (opt-in).** The connection panel has a switch, *Allow the agent to run palette commands and edit models in this tab*, off at every pairing. The permission covers every editable model loaded in the paired tab, including models added later; each call still checks the target model’s edit gate. Turned on, the tab sends `update { permission: 'read-write', tools }` and serves three edit tools: `entity_set_property`, `entity_delete_property` and `entity_set_attribute` (Name, Description, ObjectType, Tag), each on one entity per call. Each call goes through the viewer's own edit gate (edit mode, collaboration role) and is one step in the undo history, shown in the Changes panel as *Local agent · Pset.Property*; Ctrl+Z restores the previous value. An optional `expected` argument makes the edit fail with `STATE_CHANGED` if the user changed the value since the agent read it. The three property/attribute tools leave their edits unsaved in the tab. The broader palette grant also allows available export, script and network actions; their native gates and dialogs still apply. In the activity log, edit calls are marked and an applied edit shows the value before and after. Turning the switch off sends `update { permission: 'read-only' }` and takes effect at once in the tab: an edit is checked against the switch synchronously with its write, so a call that has not written yet is refused with `READ_ONLY`, and one that already wrote stays in the undo history and reports success. The tab refuses edits itself while read-only; the bridge's refusal is a second line. A bridge started `--read-only` keeps the switch disabled. If the viewer host disables `edit.model`, the switch offers palette commands alone and edit calls report the host restriction.

### Driving the main viewer through its command palette

The bridge advertises four viewer-native palette tools in addition to the model tools, plus the native operation tools described below. The names in this and the following sections are the tab's own; over MCP each is listed with the `tab_` prefix (`viewer_commands` is `tab_viewer_commands`, `viewer_screenshot` is `tab_viewer_screenshot`).

- `viewer_commands`: search with `query`, page with `offset` and `limit` (maximum 50), or inspect an exact `command_id`. Results include current availability, a reason when unavailable, toggle state when known, and the no-argument command input schema.
- `viewer_get_selection`: read model-qualified entity references from the renderer selection.
- `viewer_select`: replace selection with `express_ids` from a `model_id` (required when several models are loaded). Every id is validated before either selection channel changes. An empty array clears selection.
- `viewer_command_run`: dispatch the exact `command_id` returned by discovery. It accepts no code, DOM selectors or arbitrary command arguments.

For example, query walls with `query_entities`, select their ids with `viewer_select`, discover a command with `viewer_commands { "query": "frame" }`, then invoke `viewer_command_run { "command_id": "view:frame" }`. Discover again when the model, selection or enabled features change.

The viewer also exposes its native feature operations, and `viewer_operation_coverage` summarizes which controls they cover and lists gap IDs. Pass `section` for paged details or `section` and `row_id` for one row. See [viewer operations](viewer-operations.md).

Discovery and selection reads work while read-only. Selection changes and command dispatch require the explicit commands-and-edits grant at every pairing; `--read-only` keeps them hidden. The tab checks the grant itself immediately before dispatch, even if a bridge forwards a forbidden call. Revoking it stops new actions; already dispatched asynchronous actions may continue.

The viewer lazily mounts the palette owner on connection without opening its dialog. The agent uses the same command rows, native callbacks and live prerequisite checks as the palette, including runtime exports, templates, tours and extension commands that supply a live availability check. Commands without such a check are discoverable but refused. File-picker commands require a real browser user gesture and are refused over MCP.

A successful result says **dispatched**, not completed. Opening a clash, Flow, IDS or authoring panel exposes the native workflow; it does not run the workflow or fill its forms. This interface exposes palette entry points, not every control inside every panel. New palette features automatically appear through the existing registry/providers; no parallel agent command list is maintained.

### Seeing the viewport

`viewer_screenshot` returns what the user sees in the 3D viewport (camera, visibility, section cuts, selection highlight) as an MCP image the agent can look at, plus one line with the size and camera position. It uses the same native capture as the toolbar screenshot and `exports.screenshot`, scaled down to `max_width` pixels wide (256 to 1920, default 1024, aspect kept) and encoded as JPEG unless `format: "png"` is passed. It is read-only: it changes neither the model nor the view. It fails with `UNSUPPORTED_OPERATION` when no viewport is mounted.

Images need a bridge that forwards them: it says so with `features: ["image-content"]` in its `welcome`. Against an older bridge the tab sends a text line asking for an update instead (`npx @ifc-lite/mcp@latest --bridge`), so mixed versions keep working. A capture exceeding 3 MiB of base64 returns `INVALID_INPUT`. Retry with a smaller `max_width` or JPEG. If the bridge cannot fit an otherwise valid image in the reply, it drops the image and sends a note.

### Opening a model

`viewer_open_model` lets the agent open a model itself and waits until it has loaded. Pass `sample` for a model bundled with the viewer (`demo`, `demo-rev-b`, `hello-wall`, `infra-bridge`, `layers-demo`) or `url` for an `https` model file whose path ends in its extension (after a redirect to a path that names another model format, that one is used): IFC, IFCX, GLB, Rhino 3DM, LandXML or a point cloud, plus splats where the viewer offers them. A `.gltf` is refused, since its external buffers cannot come along with one download. The tab fetches the URL without credentials, so the server must allow cross-origin requests. Preflight refuses recognised HTML and XML error responses, empty bodies and JSON error responses whose complete body fits in the 64 KiB scan, regardless of the declared content type. Other content goes to the viewer's format detection. Downloads are capped at 512 MiB. `mode` is `replace` or `add` (federate); it may be omitted only when nothing is loaded. The result lists every open model with its `model_id`, so the agent can go straight to `query_entities`.

The call answers within about 45 seconds. If the download exceeds that budget, the call fails before starting a load. If the loader is still pending or the model has yet to register and loading continues at the deadline, the result is `state: "loading"`. If the loader has returned and its model is registered but geometry is still arriving, the result is `state: "streaming"`. Check `model_list` for progress before issuing another open. It needs the commands-and-edits grant. Replacing models that have unexported edits is refused with `STATE_CHANGED`, since the agent cannot answer the confirmation a user would get; use `mode: "add"` or ask the user to export first. Loads use the same path as the welcome card and the command palette.

For the proposed path from palette entry points to complete panel and tool workflows, see the [viewer automation plan](../architecture/viewer-automation-plan.md).

### Native viewer operations: revisions and paging

`viewer_operations` discovers parameterized native operations; `viewer_operation_inspect` runs a read-only one and `viewer_operation_execute` runs one that changes the viewer or a model. With `background: true`, a read operation returns a job, which `viewer_operation_job` reads and `viewer_operation_cancel` stops; operations with effects do not run in the background. A result is at most 1 MB, so on large models the reads below page and their expected-state tokens stay short.

For `exports.viewPdf`, a numerical scale that exceeds the printable page limit returns `INVALID_INPUT` with `details.reason` set to `limit`. Retry with a larger scale denominator. An empty view or an oversized page at the displayed scale returns `UNSUPPORTED_OPERATION` with reason `unavailable`.

With `lists.editColumn`, a column present in the reviewed list snapshot but missing from the current list returns `STATE_CHANGED/stale`. An unknown column ID returns `INVALID_INPUT/unknown-target`. Schedule ordering, editing, and playback return `INVALID_INPUT/wrong-target` when the loaded timeline belongs to another model, or `UNSUPPORTED_OPERATION/unavailable` when no timeline is loaded.

- **Change sets.** Pass either inline `json` (up to 1,000,000 characters) or the same host's JSON `artifact_id` (up to 16 MiB) to `changeSets.import`. Pass the handle from `changeSets.export` directly for large files. Import stages the set without applying its edits.
- **Expected-state revisions.** A read returns a short revision of the state a later write depends on, and the write takes it back: clash `expected_reports` (`clash.reports.read` to `clash.reports.write`), `expected_library` (`clash.groups.read` to `clash.groups.library`, `clash.groups.write`, and as `expected_groups` to `clash.drafts.create`, checked when `source` is `groups`; it also covers which workspace is active, so a workspace switch refuses any of these until you read again; `clash.groups.library` and `clash.groups.write` return the next one), validation `expected_reports` (`validation.reports.read` to `validation.reports.manage`), and zone `expected_configuration`. A write whose state changed since the read is refused; read again. These tokens are the revision string; the old full-JSON form is refused. Other operations' `expected_*` inputs keep their own documented form. None of these tokens is the `expected_revision` argument of `viewer_operation_execute`, which takes the integer revision an inspection returns.
- **Zones.** `zones.read` returns `configuration_revision` on every page, which every zone edit takes as `expected_configuration`. Each edit returns the next `configuration_revision`, so a chain of edits needs no read in between. Every zone write (`zones.set.create`, `zones.set.edit`, `zones.box.write`, `zones.box.remove`, `zones.import`, `zones.generateStoreys`) returns a receipt of ids and counts (such as `set_id`, `zone_id`, `action`, `set_count`, `zone_count`), never a set. `zones.assign` returns `element_count` (every element evaluated, assigned or not) and timing. `zones.apportion` returns `apportioned_count`, `refused_count`, `refusals` by reason, `computed_at` and `elapsed_ms`. Both calculations publish shared results and require `viewer_operation_execute` with an edit grant. Read the results with `zones.read`. Geometry and table exports discard results if their source geometry, zone definitions or assignments change during export. The table also checks its apportionment results. Colour-only updates can finish.
- **Paging.** `clash.reports.read`, `clash.groups.read` and `validation.reports.read` return one page plus `total` and `next_offset`; their storage status (`storage`, or `status` for groups) carries `phase`, `recovered`, `entry_count` and `counts` by save state for the whole library, and `items` mapping this page's ids to their save states (a map, so in no particular order). Save states whose entry is gone, such as a stuck deletion, page as rows after the entries, so `total` counts them too. Pass `next_offset` as the optional `offset` input (default 0), together with the previous page's `page_revision`, until `next_offset` is `null`. `page_revision` digests every row of the list, entries and save states included, so if anything changed between two pages the next one is refused ("The list changed since the previous page"): read again from offset 0. A read past offset 0 without `page_revision` is refused too. `zones.read` pages flat rows tagged by `kind` under one cursor: `set` (a zone set without its zones), `zone`, `apportionment` (one per computed set, with `stale` when the set changed after the run), `apportioned` and `refused` (one per element of it), and `assignment` (one per element and zone set). Follow `page.next_offset` and send `page.page_revision` back as `page_revision`, the same way; use `counts` for the number of rows of each kind. A single item too large for any page is refused, and the error names the offset and `page_revision` to continue with. The same cursor applies to `annotations.read`, `clash.results`, `document.inspect`, `document.library`, `filters.results`, `lists.run`, and `validation.results`. Their requested row limit still applies, and a large row may shorten the page. Start over at offset 0 after a stale-page error.
- **Previews.** `zones.writeback.prepare` returns `row_count`, a bounded `rows` sample and `truncated`; its token still applies every row, so review a truncated table in full with `zones.table.export`. `exports.anonymized.prepare` reports `truncated` when relationship expansion hit its work budget, and refuses a membership above 100,000 entities (`reason: "member-cap"` in the error details, also from `exports.anonymized`) or a preview above the result limit (`reason: "preview-size"`); narrow the selection or exclude types.

#### Refusal codes

A refused or failed operation returns an error code and a `details.reason` to branch on; the message says what to do.

| Code | `details.reason` | Meaning |
|---|---|---|
| `INVALID_INPUT` | `unknown-target`, `wrong-target`, `invalid-value`, `limit`, `conflict`, `refused`, `member-cap`, `preview-size` | The input is wrong: nothing by that id, a target the operation may not act on (another model's), a value of the wrong shape or range, more than the operation accepts, options that cannot be combined, a native refusal of this exact request, or the anonymized-export caps above. A different input can succeed. |
| `STATE_CHANGED` | `stale` | What you inspected changed. Read again and retry. |
| `PERMISSION_DENIED` | `disabled` | The host, edit mode or a collaboration role forbids it. |
| `UNSUPPORTED_OPERATION` | `unavailable` | The viewer is not in a state to run it now (nothing loaded, a tool or workflow busy, capacity full); waiting or another step first can succeed. |
| `READ_ONLY` | `read-only` | The call needs the commands-and-edits grant, or an inspect call asked for a write. |
| `INTERNAL_ERROR` | `internal` | The viewer itself failed. A failure after a committed write includes `committed: true`. If the cause is a `ToolExecutionError`, the response includes `cause_code` and can include `cause_reason` and `cause_details` from that error. Do not retry a committed write. |

A refusal from the edit gate also carries `details.denial`, the gate's own code: `workflow-running` and `properties-loading` are `UNSUPPORTED_OPERATION`; `switched-off`, `edit-mode` and `collab-role` are `PERMISSION_DENIED`; `id-space-exhausted` is `INVALID_INPUT` `wrong-target` (that model takes no more edits this session); `model-unavailable` is `UNSUPPORTED_OPERATION` while the model is still loading, `INTERNAL_ERROR` when its load failed, `INVALID_INPUT` `unknown-target` when it is gone and `wrong-target` when it has no editable IFC data; `properties-failed` is `INTERNAL_ERROR`. A failed `clash.run` is classified by the run's own error kind: a rule you named that no longer exists is `INVALID_INPUT` `unknown-target` (a rerun of a rule deleted since is `UNSUPPORTED_OPERATION`), a set filter that cannot run safely is `INVALID_INPUT` `refused`, no geometry or every rule disabled is `UNSUPPORTED_OPERATION`, a run cancelled or superseded by another is `STATE_CHANGED`, and an engine failure is `INTERNAL_ERROR`. Edit-gate refusals about one model also carry `details.model_id`. A failed background job reports the same code and details in `viewer_operation_job` as `error_code` and `error_details`.

A failed native library save carries the library's reason in `details.save`. Storage failures such as `unavailable`, `unreadable`, `quota`, `serialize` and `rollback_failed` return `INTERNAL_ERROR`. A full library returns `UNSUPPORTED_OPERATION` with `details.save` set to `too_many`. A clash preset import that passes the rule cap while the library still has room is `INVALID_INPUT` with reason `limit`: a smaller file can fit.

- **Anonymized export diagnostics.** `exports.anonymized` reports `prunedRelationshipCount`, `droppedPropertySetCount` and `droppedPropertyReferenceCount` with corresponding `SampleIds` arrays of up to 32 IDs. `warningCount` is the total and `warnings` shows up to 32 warning messages, each capped at 512 characters. These bounds apply to the diagnostics response. The IFC artifact uses the complete reviewed membership.

## Wiring it into a client

Run `ifc-lite mcp install --client <client> --dry-run` to inspect the command or JSON. File-based installs merge and back up existing configuration. Ordinary Claude Code installs run `claude mcp add`. For project scope use `ifc-lite mcp install --client claude-code --scope project ./model.ifc`.

```bash
# Default setup (with @ifc-lite/cli installed)
ifc-lite mcp install --client claude-code ./model.ifc
ifc-lite mcp install --client claude-desktop ./model.ifc

# Without @ifc-lite/cli installed, or with bridge mode
npx -y @ifc-lite/mcp install --client cursor -- --bridge
```

Clients: `claude-code` (uses `claude mcp add` for ordinary installs), `claude-desktop`, `cursor`,
`vscode` (user scope runs `code --add-mcp`). `--scope project` writes the
current directory's `.mcp.json`, `.cursor/mcp.json` or `.vscode/mcp.json`.
Flags after `--` go to the server. Model paths become absolute. `--name`
sets the server name in the client (default `ifc-lite`). Use
`--force` to replace an existing IFClite entry, including an older npm pin.
For Claude Code, `--force` backs up and updates `.mcp.json` at project scope
or `~/.claude.json` at user scope (under `CLAUDE_CONFIG_DIR` when set).
It preserves custom server settings such as `env`.
VS Code user-scope installs also require `--force` because its CLI replaces
same-name entries. On Windows, use project scope or open the VS Code user
configuration and paste the entry printed by install.

For file-based updates, concurrent IFClite installers targeting the same
resolved file coordinate through a lock. The installer backs up an existing
file under that lock, checks that the target and contents still match the
merge input, then publishes the complete replacement with a single rename.
A detected change aborts the update. A completed backup can remain if the
replacement fails. Other editors and client processes do not share the lock.
An external write between the final check and rename can still be overwritten,
so avoid editing or saving that config while running the installer.

On macOS, Claude Desktop launched from the Dock may have a different PATH
from your terminal. If it cannot find `npx`, use a Claude Desktop bundle when
available, or configure absolute paths for your Node installation and ensure
the server's PATH includes that installation's bin directory.

=== "Claude Code"

    The default setup is `ifc-lite mcp install --client claude-code ./model.ifc`
    (or `-- --bridge` to drive an open viewer tab). For project scope, run
    `ifc-lite mcp install --client claude-code --scope project ./model.ifc`.

    If you also want the bundled `use-ifclite` skill alongside the viewer bridge
    (`--bridge --channel`), install the repository's Claude Code plugin:

    ```bash
    claude plugin marketplace add LTplus-AG/ifc-lite
    claude plugin install ifc-lite@ifc-lite
    ```

    Ask Claude to connect to the viewer; it calls `bridge_status` and gives you
    a pairing link. Surfaces it shows with `tab_show_ui` appear over the
    viewport, and a follow-up you click there comes back to Claude. To have
    clicks arrive in the session on their own, start Claude Code with the
    plugin as a channel (research preview):

    ```bash
    claude --dangerously-load-development-channels plugin:ifc-lite@ifc-lite
    ```

    Without the flag, Claude reads the clicks with `tab_ui_events`.

    For manual registration use `claude mcp add ifc-lite -- npx -y @ifc-lite/mcp /abs/path/to/model.ifc`,
    or commit a project-scoped `.mcp.json` so the whole team shares it:

    ```json
    {
      "mcpServers": {
        "ifc-lite": {
          "command": "npx",
          "args": ["-y", "@ifc-lite/mcp", "/abs/path/to/model.ifc"]
        }
      }
    }
    ```

=== "Claude Desktop"

    Run `ifc-lite mcp install --client claude-desktop ./model.ifc`, or edit
    `claude_desktop_config.json` (`~/Library/Application Support/Claude/` on
    macOS, `%APPDATA%\Claude\` on Windows) manually:

    ```json
    {
      "mcpServers": {
        "ifc-lite": {
          "command": "npx",
          "args": ["-y", "@ifc-lite/mcp", "/abs/path/to/model.ifc"]
        }
      }
    }
    ```

    Restart Claude Desktop and the ifc-lite tools appear in the tool picker.

=== "Streamable HTTP client"

    Start the server over HTTP, then point any MCP-aware Streamable HTTP client
    at it with the bearer token:

    ```bash
    ifc-lite mcp --transport http --port 8765 --token my-secret --allow ./models
    ```

    ```
    Endpoint:   http://127.0.0.1:8765
    Header:     Authorization: Bearer my-secret
    ```

    Each session starts empty: call `model_load` first.

Cursor, Windsurf, Goose, and Zed all accept the same `npx -y @ifc-lite/mcp <file>` stdio command.

### Claude Desktop bundle

If you have an `ifc-lite-<version>.mcpb` bundle, open it in Claude Desktop
and follow the extension installation prompt. You can select multiple IFC
files to load on startup. The server can also open files from the selected
models' folders. If a selected file moves, update the extension configuration
before restarting it. The bundle includes the server, its dependencies and
WASM runtimes, and uses Claude Desktop's Node runtime.

### MCP Registry

The Registry identifier is `io.github.LTplus-AG/ifc-lite`. Once a version is
listed, registry-aware clients can use the entry to configure the matching
`@ifc-lite/mcp` npm version over stdio. You can supply IFC paths as optional
positional arguments to load models on startup.

## Errors that keep the agent in the loop

Domain errors come back inside the tool result with `isError: true` and a stable `structuredContent.code`, rather than aborting the JSON-RPC call. That keeps the model reasoning instead of failing the chain. A tool whose `outputSchema` only describes success (`script_run`, `script_run_mutate`) leaves `structuredContent` off its error results, because clients validate it against that schema; the same `{ code, message, details, hint }` envelope is JSON in the last text block instead:

```jsonc
{
  "isError": true,
  "content": [{ "type": "text", "text": "Entity not found in model 'arch'" }],
  "structuredContent": {
    "code": "ENTITY_NOT_FOUND",
    "details": { "model_id": "arch", "express_id": 42 },
    "hint": "Use query_entities to discover valid IDs."
  }
}
```

## Programmatic embedding

For a Tauri, Electron, or Node host, build a server and wire it to a transport directly. The public surface is exported from `@ifc-lite/mcp`:

The `HttpTransport` constructor accepts `maxSessions` (default `1000`) and
`sessionIdleMs` (default `30 * 60_000`). The limit includes sessions whose
factory is still building. At capacity, a new `initialize` may reclaim the
oldest session that has been idle for the window, has no request in flight or
open event stream, and holds no unpublished layer drafts. A request settling
or an event stream closing restarts the idle window. Reclamation happens only
when admitting a new session; there is no timer sweep.

If no safe session can be reclaimed, initialization returns HTTP `503` with
`error: 'session-capacity'` and ends no session. A request for an unknown or
reclaimed session returns HTTP `404` with `error: 'unknown-session'`; the
client can initialize again without a `Mcp-Session-Id` header (an `initialize`
that still carries the old id gets the same `404`). A request that
requires a session but omits the header returns HTTP `400`. These capacity
options are available to library callers; the CLI uses their defaults. The
constructor throws a `RangeError` for a `maxSessions` that is not an integer of
at least 1 or a `sessionIdleMs` that is not a finite number of at least 0.

```ts
import {
  createMCPServer,
  StdioTransport,
  loadIfcModel,
  InMemoryModelRegistry,
} from '@ifc-lite/mcp';

const registry = new InMemoryModelRegistry();
registry.add(await loadIfcModel('./model.ifc'));

const server = createMCPServer({ version: '0.1.0', registry });
const transport = new StdioTransport();
await transport.connect(server);
```

A model returned by `loadIfcModel` exposes the existing SDK methods
`bim.store.addElementType`, `assignType`, `addMaterial`, `addMaterialLayerSet`,
`addMaterialLayerSetUsage` and `assignMaterial`. These embedded methods use
`@ifc-lite/create`'s shared schema-aware writers; they are not new JSON-RPC tool
names. Each successful call records one complete operation for the public
`mutation_undo` tool. A refused layer or layer-set field creates no orphan
helpers. Thicknesses and offsets are metres, converted to the model's units;
IFC2X3 uses its live `IfcOwnerHistory` and rejects IFC4-only fields such as
layer/set `Description`.

```ts
import { loadIfcModel } from '@ifc-lite/mcp';

const loaded = await loadIfcModel('./model.ifc', { modelId: 'building' });
const material = loaded.bim.store.addMaterial(loaded.id, { Name: 'Concrete' });
const { expressId: layerSetId } = loaded.bim.store.addMaterialLayerSet(loaded.id, {
  LayerSetName: 'Concrete layer',
  MaterialLayers: [{ Material: material.expressId, LayerThickness: 0.2 }],
});
```

For an in-process host (no child process, no sockets), use `InProcessTransport` and send JSON-RPC envelopes directly:

```ts
import { InProcessTransport } from '@ifc-lite/mcp';

const transport = new InProcessTransport();
await transport.connect(server);

const initResp = await transport.send({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'host', version: '1' },
  },
});
```

The server speaks MCP `2026-07-28` and the 2025 revisions `2025-11-25`, `2025-06-18` and `2025-03-26`, chosen per message:

- A request whose `params._meta` carries `io.modelcontextprotocol/protocolVersion: "2026-07-28"` (with `io.modelcontextprotocol/clientCapabilities`) is served on its own, with no `initialize`. `server/discover` lists `2026-07-28` and the capabilities. `logging/setLevel`, `ping`, `initialize` and `resources/subscribe` answer `-32601` there, and no `list_changed`, `resources/updated` or log notifications are sent (`subscriptions/listen` is not served yet). Over HTTP such a request carries no `Mcp-Session-Id` and must send `MCP-Protocol-Version`, `Mcp-Method` and, for `tools/call`, `prompts/get` and `resources/read`, an `Mcp-Name` equal to the body's name or uri. GET and DELETE with a 2026-07-28 `MCP-Protocol-Version` and no `Mcp-Session-Id` answer `405`. A JSON-RPC error goes out as `400` (bad envelope, header mismatch, `-32022` unknown revision, `-32021` missing client capability), `404` (unknown method), `503` (session limit, shutdown), `500` (a session factory that drops the session id) or `200` (anything else). The response is SSE only for a `tools/call` that asks for progress.
- Anything else is a 2025 client and opens with `initialize`, which never negotiates `2026-07-28`: an unknown requested version gets `2025-11-25`.

Besides tools, resources and prompts, the server answers `resources/templates/list` (the entity URI template) and, for 2025 clients, `logging/setLevel` (server log lines at or above the level arrive as `notifications/message`). A tool's required scope is at `_meta["ifc-lite/scope"]` in `tools/list`. `notifications/resources/list_changed` follows the loaded models: a custom `ModelRegistry` that implements the optional `onChange` gets it for every change, one without it only for changes made by a tool call.

### Loaded-model design placement

`place_curtain_wall`, `place_grid` and `place_grid_column` create elements in
an existing model through the same builders as the Model workspace and typed
SDK. Supply `storey_express_id`, canonical PascalCase `params`, and `model_id`
when more than one model is loaded. `place_grid_column` also requires
`binding: { GridId, IntersectingAxes: [axisIdA, axisIdB] }`; its storey-local
`Position` must match the live crossing. Profiled columns may supply `Profile`
instead of `Width`/`Depth`.

Each call creates a new element and records one `mutation_undo` batch,
including all curtain-wall parts or grid-placement helpers. Lengths are
metres; grid `Direction` is radians. These tools require mutation scope.

### Loaded-model storeys

`storey_list` lists the live storeys, highest first, with elevation,
floor-to-floor height and element count. `storey_add` adds an
`IfcBuildingStorey` under the building, either from explicit `Name` and
`Elevation`, or from `reference_storey_express_id` and `side`, taking the
neighbours' naming and spacing. `storey_edit` re-levels a storey:

- `kind: "elevation"` moves that storey only;
- `kind: "floor_height"` shifts every storey above by the same amount.

Contents move through real placement writes, walls attached to the storey above
resize, and stairs refit. `storey_plan_edit` is the dry run. It reports the
storeys and elements that would move, the walls and stairs that would change,
and every refusal: zero spacing, crossing a neighbour, a stair with no valid
flight, or a shared placement. It also lists notices for elements the edit
leaves as they are. A refused `storey_edit` writes nothing. `storey_delete`
takes `mode`:

- `empty`, refused while the storey holds elements;
- `move` with `target_storey_express_id`;
- `delete_contents`.

`storey_plan_add` accepts `Name`, `Elevation`, optional `reference_storey_express_id` and `building_express_id`, and returns the SDK plan's `refusal`, `bindings` and `unresized` elements without writing. `set_top_constraint` takes an `express_id` and the SDK `constraint` shape: `{kind: "fixed"}`, `{kind: "storeyAbove"}`, `{kind: "storey", storeyId}`, `{kind: "slab", slabId}` or `{kind: "roof", roofId}`. Roof constraints apply to walls.

`copy_to_storeys` takes `express_ids` and `storey_express_ids`. It returns selected copies and `unattachedTops` notices per storey, carrying hosted children through the shared copy operation. Copied constraints and containment survive export and reopen.

Lengths are metres. Each write is one `mutation_undo` batch. The dry runs work
in read-only scope.

`edit_hosted_element` edits an existing wall-hosted opening, door or window
through the shared Model workspace core. Supply `express_id`, `model_id` when
federated, and a nonempty `patch` containing `OverallWidth`, `OverallHeight`,
`Offset` and/or `Sill` in metres. It resizes or moves the actual cut and filling
without replacing identity or relationships. Unsupported, overlapping and
out-of-host changes leave the graph unchanged. The tool requires mutation scope;
one `mutation_undo` restores the previous graph.

### Physical command edits

`copy_elements` and `array_elements` copy selections with their hosted
dependants, fresh GlobalIds and the viewer array policy. They return one entity
per selected element per transform (a door selected with its wall included),
and `unattachedTops` lists the copies whose top could not follow their new
storey, with the reason; the message names them too. `duplicate_element`
accepts an `express_id`, explicit IFC `offset` and optional `Name`; it preserves
the viewer Duplicate naming policy and copies the complete hosted graph.
`edit_element_geometry` accepts a discriminated `operation`: `transform`
(move/rotate), `align`, `size`, `wall_endpoints`, `split`, or `trim_extend`. Coordinates
are IFC storey-local metres; rotation angles are radians. Dimension names
retain their IFC spelling (`Depth`, `XDim`, `YDim`).

`mirror_elements` reflects upright products about a two-point, storey-local XY
axis in metres, with optional `copy`. Hosted openings remain attached and door
handedness flips.

`add_classification` creates or reuses an IFC classification system and
reference, optionally associating `objects`. `assign_classification` associates
more objects with an existing classification or reference.

Supply `model_id` when multiple models are loaded. These tools require mutation
scope. Each write records one `mutation_undo` batch including its graph helpers.
Unsupported shapes, independent hosted copies, unsafe shared geometry, read-only
access and ambiguous model routing refuse without partial IFC writes.

For `align`, provide `reference_id`, `express_ids` and `mode` (`left`, `centre`,
`right`, `top`, `middle` or `bottom`). The reference and targets must occupy one
storey. Bounds come from fresh native meshes, including current overlay edits;
install the WASM runtime. Each target receives its own storey-local translation
in one atomic batch. A selected host governs its placement dependants, which move once; joined neighbours follow and
one Undo restores the entire graph. A fixed reference joined to a target, or
hosted/joined targets requiring incompatible shifts, refuses before writing.

### Native Room operations

`room_command` accepts `storey_express_id` and `command` with `query`, `auto`,
`pick`, `footprint`, `update` or `edit`. It uses current native wall/space
geometry and the retained native Room topology; install the WASM runtime.
Supply `model_id` when multiple models are loaded. Each write records one
`mutation_undo` batch including synchronized spaces. Unsupported shapes,
occupied Footprint, read-only access, and ambiguous routing refuse without
partial writes. Preparation refuses stale model state and observes request
cancellation before committing. Session termination and model removal release
the retained native layout handles.

`query_rooms` is available with read-only tokens. It accepts `storey_express_id`,
optional `model_id`, and optional `settings` (`weld`, `minArea`, `boundary`),
and delegates to the same native candidate service without IFC or Undo writes.
Write actions remain protected by `room_command`'s mutation scope. Unchanged
headless storeys reuse prepared geometry; source, overlay or journal changes
invalidate it, and model removal releases the cache.

A cancelled request gets no response (MCP cancellation; over HTTP in JSON
mode the POST answers JSON-RPC `-32800`). Concurrent changes or preparation
ownership return `STATE_CHANGED` with `details.retryable: true`. An unavailable native
runtime returns `UNSUPPORTED_OPERATION` with reason `NATIVE_RUNTIME_UNAVAILABLE`.
Malformed commands and unsupported input shapes retain `INVALID_INPUT`.

`propose_flow` lets a read-only MCP caller run a native read/AI-only graph to
a pending artifact. It rejects declared or node-defined effects and permits
only `model.read` and `network.ai`. The current read scope and model allowlist
still apply; the separate `resume_flow` requires current mutate authorization.
MCP responses and checkpoint budgets include provider usage receipts without
prompts, replies or credentials; receipt history survives subsequent pauses.

### Door topology

`model_door_topology` returns paged, model-local door and space evidence for
a loaded STEP model. Pass both `from_space` and `to_space` to request a
minimum-door route. Use `offset` and `limit` with the returned `next_offset`
to page through results. Route pages include the space at each end of the
returned door sequence. A door with a disputed association is excluded
from routes, and a missing route refers to the known graph. Both `found`
and `no_known_route` report `work_limit_reached` when door analysis runs
out of work budget. A shorter route may exist when the flag is true.
Pages list at most `limit` authored boundaries per door and report the full
`authored_boundary_count`. Pass `door` alone with an IfcDoor EXPRESS ID to
read that door with every authored boundary.

Set `spatial: true` to include sampled room occupancy, shared walls, and stair
and ramp endpoints. With both route endpoints, this mode returns `connectors`
instead of `doors` so the path can include vertical connections.

## Captured native Review reads

`review_findings` is a `read` tool, available in read-only configurations without
validation, mutation or export permission. It reads facts retained by actual
`ids_validate`, `check_rules` and Flow `ids.validate` producers in the same
registry, transport session and principal. It does not rerun an analysis, create
an editor, write an artifact, publish a record or make a human decision.

Arguments are `sources` (default all known kinds), optional `model_ids`, and
`max_findings` (default 128, maximum 512). Validation includes both IDS and
information-rule reports; clash, comparison, BCF and linked sources are explicit
`unsupported` captured native host inputs. Supplied historical analysis runs
can include clash records; see [Supplied historical Review inputs](#supplied-historical-review-inputs)
below. Validation without a captured producer
is `not-run`, with unknown totals rather than a fabricated complete empty run.

Every retained run has a unique producer capture ID, definition SHA-256, full
raw-source SHA-256 and byte length for each actual target, native specification
counts and completion time. The sampled model fingerprint remains a separate
rule-target/cache identity. Reads check the original owner/store/source handles
and monotonic overlay revision. A changed or replaced source retains its native
facts as incomplete; replaced source identities cannot bind through a reused
session model ID. Runs captured with pre-existing overlay edits are
`partial-source` because these native producer inputs do not prove complete
effective-overlay attribute/property coverage.

The caller's model scope applies to the entire native target envelope. If a
multi-model run contains an excluded target, its rows, names, proof digests,
coverage and run metadata are all withheld. A principal refresh cannot inherit
another principal's captures. Selection of a subset of a multi-model run also
withholds that run rather than inventing per-model applicability counts.

Output reports exact retained finding counts and omitted rows separately from
rendered card totals. Titles, descriptions, labels and other presentation detail are limited to
512 characters per field with clipping reported; source/element identity fields
retain their native values under separate capture limits. Capture work is bounded to 64 models, 64 MiB of source
bytes, 256 specifications, 100,000 native value nodes, 1,048,576 native text characters. At most 32 operations may be awaiting proof or native producer settlement, independently of the 32 retained successful contexts. A refused capture produces explicit unavailability, leaving
the independent native analysis result intact. Portable saved input and the
CLI/viewer source providers use the separate supplied historical mode below.

Successful reruns replace the same producer/definition/full-source ownership context only after settlement. Relative ordering follows operation initiation, before proof hashing; older asynchronous completion cannot replace newer success or clear a newer refusal. Producer failure or cancellation releases its pending reservation. A proven newer failed attempt keeps earlier matching facts under their original run ID and completion time as historical, incomplete evidence, even when the earlier source proof completes later. If a later operation replaces that failure proof before an older pending capture can establish equality, the older capture is conservatively omitted with `capture-bound` and unknown historical coverage. `latestAttempt` reports the latest operation outcome and its proof when available; failure before proof does not invent a matching definition or source identity. A later genuine operation can recover transient refusal.

Distinct contexts use bounded oldest-settled retention. Eviction sets `retention.inventoryOmitted`; omitted historical run counts remain unknown. `bounds.knownFindingsScope` is `retained-current-contexts`, so retained row counts never claim a complete historical inventory. If an older proof-pending operation outlives eviction of potentially newer context evidence, its later capture is conservatively refused as `capture-bound`; its independent native report remains intact. This uncertainty uses only a flag on the bounded pending record; `retention.captureRefusal` discloses the resulting `capture-bound` omission without relabelling a newer successful operation. Reads do not change retention or analysis state. If a retained context is replaced or evicted while a read awaits its source proof, that read returns `capture-bound` unavailability rather than claiming older rows as current; a later read can project the newer facts.

Native Review bounds separate `presentationComplete` (all retained rows and text fit the response limits) from `nativeCoverageComplete` (the retained native runs are complete and fresh, with no omitted capture inventory). A complete presentation can still describe a stale or partially evaluated run. Both checks use current model ownership and permissions after source hashing; access revoked during that await suppresses the entire captured target envelope.

Known credentials resolved by an authorized native Flow run are enrolled in
private owner memory before the graph executes, including the exact trimmed
form consumed by native XML text. Native capture and final reads
refuse evidence containing those values, including older captures or enrollment
during an awaited source hash. Credential work is bounded to 256 input entries per enrollment, 128 distinct values,
16,384 UTF-8 bytes per value and 1,048,576 bytes per owner; overflow permanently
refuses that owner's Review reads without discarding previously known values.
Refused sources report unknown finding counts, not zero. Capture reservations are bounded synchronously before proof work; final ownership, permission and evidence checks still run after hashing. Excess admission preserves already retained native facts and provenance. Capacity overflow is transient; credential enrollment overflow is the permanent security refusal described above.


### Supplied historical Review inputs

`review_findings` accepts optional `saved_analysis_runs` and
`saved_validation_reports` arrays containing the existing portable saved wire
formats. Supplying either selects the historical reader for that call; omitting
both retains the captured native reader. Selectors and row limits remain the
same. Imported evidence does not attest execution or become current merely
because a payload claimed current freshness: provenance is `imported`, lifecycle
is historical/not evaluated, and native coverage remains incomplete.

Binding uses the full source SHA-256 and duplicate-checked actual identity
columns of authorized loaded models. Sampled fingerprints and last-write GUID
maps do not establish uniqueness. Missing proof/capability, duplicate identities,
source replacement, edits, permission revocation and work bounds remain explicit.
The read never reparses each row, creates an editor, reruns analyses, saves an
artifact or changes the scene. Known credentials and owner admission retain the
same pre/final refusal boundary as captured native reads.

The registered Flow `review.snapshot` accepts the corresponding optional JSON
params `savedAnalysisRuns` and `savedValidationReports`. MCP supports captured
native reads when those params are absent. CLI and viewer Flow hosts support the
supplied historical mode and explicitly refuse unsupported native session reads;
they do not fabricate an empty native result.

Supplied analysis libraries advertise only the record kinds they contain. An
explicit empty saved-validation-report collection declares available empty
validation history; an empty mixed analysis library declares neither validation
nor clash history. `bounds.knownFindings` counts only supplied historical rows,
not unprovided source kinds or independently evaluated native coverage. Source
states distinguish unavailable evidence from an available empty collection.

## Durable Flow BCF publication recovery

`run_flow` and `resume_flow` route `bcf.createTopic` / `bcf.addComment` through
the native durable publication gateway. The credential-free journal lives at
`IFCLITE_BCF_OUTBOX_DIR` or `~/.ifc-lite/bcf-outbox`. Local MCP and CLI share it;
authenticated callers use separate stable namespaces derived from their
principal, so a new transport session retains the same recovery state.
Preserve this directory across process restarts. Unresolved writes refuse an
identical send even when the server committed before the response was lost.

`bcf_publications_list` requires read permission and returns `entries`, including
intent, state and any receipt. Recovery requires mutate permission:

1. Call `bcf_publication_check` with `entry_id`, current `capabilities` such as
   `network.fetch:bcf.example.com`, and optional `token_env`. Reading that token
   requires its exact `secret.read:<NAME>` capability in `capabilities`, which
   is only a request: the server reads the variable only if it was started with
   `--bcf-grant secret.read:<NAME>`. The check reads the
   original server target and durably records manual candidate GUIDs, including
   trim-equivalent free text. Rewritten or omitted payload fields make unmatched
   objects unavailable rather than proving absence. Revoked
   grants never inherit authorization from the original run.
2. Review the matching candidates, then call `bcf_publication_reconcile` with
   `entry_id` and one exact `candidate_guid`. It binds the previously checked
   server identity to the original target and payload and saves a receipt.
   Arbitrary GUIDs and live send ownership are refused.
3. Restarting preserves that receipt. A separately reviewed next publication
   uses its own intent; recovery never blindly resends the uncertain create.

Checks and reconciliation are denied in read-only mode. Tokens are neither
persisted nor returned; a publication payload containing a known run secret is
refused before sending. Successful BCF response DTOs redact the actual resolved
bearer, including literal and Player tokens, after the original receipt is saved.
The browser content library and external vendor/OAuth
acceptance remain separate from this native recovery lifecycle.

A remote HTTP session must carry a stable authenticated principal for BCF
publication or recovery. A session id alone is insufficient: replacing it
would lose the recovery boundary. Such a session can still run ordinary model
flows, but cannot write BCF publications or inspect the local CLI journal.

When the caller explicitly supplies `confirm_full_read_access: true` and the
latest complete successful check proves the server collection is empty,
`bcf_publication_confirm_absent` with `entry_id` records a separate explicit
absence decision. It requires mutate permission, sends no write and permits
only a later deliberate Flow run to send the same intent again. An absent check
alone never releases a create; a newer unavailable or denied check invalidates
the earlier absence evidence. Live send ownership also blocks this decision.

Native BCF listing is bounded: `bcf_publications_list` accepts `limit` (1–1000)
and the preceding `cursor`, and returns `{entries,nextCursor?}`. Follow every
`nextCursor`, including empty progress pages; the pages are not a snapshot
across concurrent inserts. Recovery by known `entry_id` remains available when
new-create capacity is exhausted; existing immutable receipts are retained.

If a sending process cannot be identified on this machine, `bcf_publication_check`
requires an operator to establish that the old process has stopped and explicitly
pass `confirm_owner_stopped: true`. This assertion is persisted, never overrides
an observed live sender, and does not send or retry a create. `token_env` requires
its exact `secret.read:<NAME>` request and the host's `--bcf-grant` for it, and
may contain a short nonempty bearer.

An empty read without this explicit full-scope confirmation is `unavailable`,
even with a bearer token. Tokens never imply full visibility. Filtered, partial
or incomparable reads cannot safely release a write; old persisted absence
records without the confirmation marker remain readable but cannot authorize
release. Only a caller who knows the original write’s complete access scope
should make this assertion; live vendor authorization is not qualified.

Unsupported native Review mode is refused before graph effects on CLI/viewer hosts. Supplied historical parameters and Player overrides remain supported; MCP additionally supports captured native Review. Validated restored nodes are not executed or required to reacquire their former services.

## Why agents plus BIM

MCP is the richest integration: stateful sessions, live viewer control, subscriptions, and a permission model. But it is not the only way to give an agent BIM capability. If your agent already runs shell commands, the [CLI](cli.md) is often enough:

- `ifc-lite ask model.ifc "how many walls?"` answers common questions in plain language through a local recipe engine, with no external AI service involved.
- `ifc-lite eval model.ifc "<expr>"` runs arbitrary SDK expressions, and `ifc-lite schema` dumps the full API so an agent can discover it first.

Reach for MCP when you want the model held open across a conversation, the viewer in the loop, or scoped permissions. Reach for the CLI when a one-shot command answers the question. Both share the same kernel, so results are consistent either way.

See the [`@ifc-lite/mcp` README](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/mcp) for the complete tool and resource catalogue.
