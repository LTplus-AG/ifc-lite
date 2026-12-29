# Parameterized viewer operations

The viewer's local agent connection offers a bounded operation gateway alongside
its existing model tools and command palette gateway. It uses native SDK adapters
and store actions. Most services work with their panels closed; renderer and editor prerequisites remain explicit.

`viewer_operation_coverage` returns a summary with each audited panel, viewport
tool, toolbar export, and non-panel row's ID, completeness, gap count, and gap IDs.
An audit is complete when all inventoried controls are classified and every
registered operation has an implemented control binding. Some classified
controls still require native browser, credential, or review interactions.

Pass `section` (`panels`, `tools`, `exports`, `non_panel`, or `human_only`)
to get detailed rows. Use `row_id` to inspect one row, for example
`{"section":"panels","row_id":"appearance"}`. Use `limit` (default 3, maximum 5)
and follow `next_offset` as the next request's `offset` until it is `null`.
Detailed rows show control bindings, classifications, reasons, and any gaps.
A control that lists several operations is marked `grouped`. The audit does not
assign each operation to a specific part of that control.

The full migration acceptance criteria are in
[the architecture plan](../architecture/viewer-automation-plan.md).

| Tool | Purpose |
| --- | --- |
| `viewer_operations` | Search by task with bounded pages; pass `operation_id` to describe its exact schema and effects. |
| `viewer_operation_inspect` | Run a read-only operation, optionally as a background job. |
| `viewer_operation_execute` | Run a declared native operation with the current commands and edits grant. |
| `viewer_operation_job` | Inspect an owned job's actual state, progress and result. |
| `viewer_operation_cancel` | Request cancellation; inspect until the native runner settles. |
| `viewer_operation_coverage` | Summarize coverage or page through one section's control bindings and boundaries. |
| `viewer_artifacts` | List connection-owned completed exports. |
| `viewer_artifact_read` | Read a bounded base64 chunk of an export. |
| `viewer_artifact_download` | Dispatch a native browser download; this does not confirm a saved file. |
| `viewer_artifact_delete` | Release an owned artifact. |

Discover operations by task or owner. Families include native authoring with
preview/apply/Undo; picking, selection, visibility, camera, sections and measurements;
clash, IDS and comparison; lists, charts, schedules and cost; appearance, drawing,
documents and presentation; sources, point clouds, BCF, collaboration, semantic
links, Flow, scripts, extensions and Assistant workflows. Export operations return
real artifacts through the same producers used by the viewer. Native source,
role, geometry and feature refusals remain authoritative.

## Create and verify a distance

This example adds a measurement to the current viewer session. You can try it
before opening a model. In an MCP connection to a browser tab, use the
`tab_` prefix on the tool names below, for example `tab_viewer_operations`.

1. Call `viewer_operations` with `{"query":"measure distance"}`. To see the
   exact inputs and effects, call it again with
   `{"operation_id":"measurements.distance"}`. Discovery leaves the view unchanged.
2. Finish or cancel any measurement in progress. Check that the viewer tab
   grants the connection permission to run commands and edits.
3. Send these arguments to `viewer_operation_execute`. Use a fresh key for
   each new measurement.

```json
{
  "operation_id": "measurements.distance",
  "input": { "start": [0, 0, 0], "end": [3, 4, 0] },
  "idempotency_key": "distance-request-1"
}
```

Expect `result.distance` to be `5` metres. Keep `result.id`. To check the
measurement, call `viewer_operation_inspect` with
`{"operation_id":"measurements.read","input":{}}` and find that ID in
`result.distances`. To remove only this example, execute
`measurements.deleteDistance` with the returned ID as `input.id`.

If the reply was lost, retry the **same arguments on the same connection**.
The key prevents a second measurement. Changing an endpoint requires a new
key. If execution returns `READ_ONLY`, check the tab's grant and make sure
you used the execute tool for the write.

## Choosing a model and handling revisions

Coordinates in the viewport operations are renderer **Y-up metres**. Entity
operations use local `express_ids` scoped by `model_id`; renderer offsets are
resolved by the native federation adapters. Camera and renderer operations need a
mounted viewport, and script undo/redo needs the script editor mounted. Most other
services work with their panels closed; an operation that needs a mounted surface
says so in its error.

For a model edit, inspect the target first and pass the revision you read as
`expected_revision`. If the viewer refuses a stale request, inspect again and
review the changes before retrying with the new revision and a fresh key.

Running and completed jobs refuse model replacement, geometry
replacement and subsequent native edits. Results are limited to 1 MB. The optional
idempotency key retains an outcome for up to 100 synchronous requests per host;
once 100 keys are held, a new keyed request is refused until the agent reconnects;
reusing a key with changed input, model or explicit expected revision is refused.
A retry retains its outcome after its own successful revision change.

A background request returns `running`, never a fabricated completed analysis.
Cancellation is forwarded to the native service. A cancellation request can still
report `running` until that service actually settles. Jobs are owned by the
viewer host and are bounded to 32 retained records.

Each operation declares effects independently of the SDK namespace. Sensitive
model, artifact, network and publication effects additionally require an explicit
native policy. They reuse native transactions, provider permissions and exact
candidate review. The commands and edits grant does not replace those boundaries.
Browser file pickers, credential prompts and concrete external publication
approval retain their existing user interaction.

Model-required operations accept `model_id` from `model_list`. Viewer/session
operations, including numerical measurements and lighting, omit `model_id` and
can run before loading IFC. Discover `needs` before executing an operation. Model
reads reject stale model identities and revisions; model-free settings are not
invalidated by unrelated IFC loads.

Native authoring operations prepare detached candidates, then apply the exact
candidate through their native transaction and undo path. Cancellation before
commit refuses the write. Once a native write is admitted, the gateway waits for
its actual outcome; it does not claim cancellation rolled the write back. Native
limitations remain visible in operation descriptions and results.

Exports retain bounded, opaque handles owned by the connection. Read them in
chunks of at most 65,536 bytes. Handles expire at disconnect and cannot be read by
another connection. The connection retains at most 32 artifacts and 128 MiB.

Feature arrays own input/output schemas, effects and handlers. The build derives
a metadata-only catalogue and lazy module loaders with
`pnpm viewer:operations:update`; the viewer build rejects stale generated files.
Discovery does not import feature implementations. Execution verifies the loaded
handler's contract against that catalogue before calling it.

Document and BCF discovery is paged and excludes embedded media bodies. Document
block/page edits use compact revision guards and preserve existing images and AI
provenance. Inspect operation schemas for each page limit and supported native
JSON codec; use artifact reads for full exports rather than discovery responses.

Coverage tests reject unregistered bindings and unaudited new panels. Viewport tools
and toolbar exports are audited from hand-kept lists, so a new tool or export must be
added to them by hand. Native
GPU success still requires a real renderer and suitable source fixtures; a tested
refusal does not establish successful rendering or scan analysis.
