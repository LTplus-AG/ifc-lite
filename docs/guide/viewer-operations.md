# Parameterized viewer operations

The full WebGPU web viewer (`apps/viewer`) offers a bounded operation gateway over MCP bridge (`ifc-lite mcp --bridge`, stdio only) alongside its model tools and command palette gateway. It uses native SDK adapters and store actions. Most services work with their panels closed; renderer and editor prerequisites remain explicit.

!!! note "Which viewer?"
    This page covers the full **WebGPU web viewer (`apps/viewer`)** paired via `ifc-lite mcp --bridge` (tool names carry a `tab_` prefix over MCP). For the lightweight single-page **WebGL 2 CLI viewer** (`ifc-lite view` / `ifc-lite mcp model.ifc --viewer`), see [3D Viewer & Analysis](viewer-api.md).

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

## Revisions, paging and refusal codes

`viewer_operations` discovers parameterized native operations; `viewer_operation_inspect` runs a read-only one and `viewer_operation_execute` runs one that changes the viewer or a model. With `background: true`, a read operation returns a job, which `viewer_operation_job` reads and `viewer_operation_cancel` stops; operations with effects do not run in the background. A result is at most 1 MB, so on large models the reads below page and their expected-state tokens stay short.

For `exports.viewPdf`, a numerical scale that exceeds the printable page limit returns `INVALID_INPUT` with `details.reason` set to `limit`. Retry with a larger scale denominator. An empty view or an oversized page at the displayed scale returns `UNSUPPORTED_OPERATION` with reason `unavailable`.

With `lists.editColumn`, a column present in the reviewed list snapshot but missing from the current list returns `STATE_CHANGED/stale`. An unknown column ID returns `INVALID_INPUT/unknown-target`. Schedule ordering, editing, and playback return `INVALID_INPUT/wrong-target` when the loaded timeline belongs to another model, or `UNSUPPORTED_OPERATION/unavailable` when no timeline is loaded.

- **Change sets.** Pass either inline `json` (up to 1,000,000 characters) or the same host's JSON `artifact_id` (up to 16 MiB) to `changeSets.import`. Pass the handle from `changeSets.export` directly for large files. Import stages the set without applying its edits.
- **Expected-state revisions.** A read returns a short revision of the state a later write depends on, and the write takes it back: clash `expected_reports` (`clash.reports.read` to `clash.reports.write`), `expected_library` (`clash.groups.read` to `clash.groups.library`, `clash.groups.write`, and as `expected_groups` to `clash.drafts.create`, checked when `source` is `groups`; it also covers which workspace is active, so a workspace switch refuses any of these until you read again; `clash.groups.library` and `clash.groups.write` return the next one), validation `expected_reports` (`validation.reports.read` to `validation.reports.manage`), and zone `expected_configuration`. A write whose state changed since the read is refused; read again. These tokens are the revision string; the old full-JSON form is refused. Other operations' `expected_*` inputs keep their own documented form. None of these tokens is the `expected_revision` argument of `viewer_operation_execute`, which takes the integer revision an inspection returns.
- **Zones.** `zones.read` returns `configuration_revision` on every page, which every zone edit takes as `expected_configuration`. Each edit returns the next `configuration_revision`, so a chain of edits needs no read in between. Every zone write (`zones.set.create`, `zones.set.edit`, `zones.box.write`, `zones.box.remove`, `zones.import`, `zones.generateStoreys`) returns a receipt of ids and counts (such as `set_id`, `zone_id`, `action`, `set_count`, `zone_count`), never a set. `zones.assign` returns `element_count` (every element evaluated, assigned or not) and timing. `zones.apportion` returns `apportioned_count`, `refused_count`, `refusals` by reason, `computed_at` and `elapsed_ms`. Both calculations publish shared results and require `viewer_operation_execute` with an edit grant. Read the results with `zones.read`. Geometry and table exports discard results if their source geometry, zone definitions or assignments change during export. The table also checks its apportionment results. Colour-only updates can finish.
- **Paging.** `clash.reports.read`, `clash.groups.read` and `validation.reports.read` return one page plus `total` and `next_offset`; their storage status (`storage`, or `status` for groups) carries `phase`, `recovered`, `entry_count` and `counts` by save state for the whole library, and `items` mapping this page's ids to their save states (a map, so in no particular order). Save states whose entry is gone, such as a stuck deletion, page as rows after the entries, so `total` counts them too. Pass `next_offset` as the optional `offset` input (default 0), together with the previous page's `page_revision`, until `next_offset` is `null`. `page_revision` digests every row of the list, entries and save states included, so if anything changed between two pages the next one is refused ("The list changed since the previous page"): read again from offset 0. A read past offset 0 without `page_revision` is refused too. `zones.read` pages flat rows tagged by `kind` under one cursor: `set` (a zone set without its zones), `zone`, `apportionment` (one per computed set, with `stale` when the set changed after the run), `apportioned` and `refused` (one per element of it), and `assignment` (one per element and zone set). Follow `page.next_offset` and send `page.page_revision` back as `page_revision`, the same way; use `counts` for the number of rows of each kind. A single item too large for any page is refused, and the error names the offset and `page_revision` to continue with. The same cursor applies to `annotations.read`, `clash.results`, `document.inspect`, `document.library`, `filters.results`, `lists.run`, and `validation.results`. Their requested row limit still applies, and a large row may shorten the page. Start over at offset 0 after a stale-page error.
- **Previews.** `zones.writeback.prepare` returns `row_count`, a bounded `rows` sample and `truncated`; its token still applies every row, so review a truncated table in full with `zones.table.export`. `exports.anonymized.prepare` reports `truncated` when relationship expansion hit its work budget, and refuses a membership above 100,000 entities (`reason: "member-cap"` in the error details, also from `exports.anonymized`) or a preview above the result limit (`reason: "preview-size"`); narrow the selection or exclude types.
- **Anonymized export diagnostics.** `exports.anonymized` reports `prunedRelationshipCount`, `droppedPropertySetCount` and `droppedPropertyReferenceCount` with corresponding `SampleIds` arrays of up to 32 IDs. `warningCount` is the total and `warnings` shows up to 32 warning messages, each capped at 512 characters. These bounds apply to the diagnostics response. The IFC artifact uses the complete reviewed membership.

### Refusal codes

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
