# @ifc-lite/flow-nodes

The viewer and CLI already include this package; install it with [`@ifc-lite/flow`](https://www.npmjs.com/package/@ifc-lite/flow) only to run the standard BIM nodes in a custom host. The standard node library for `@ifc-lite/flow`, built on the ifc-lite SDK (`BimContext`). Portable nodes run in the viewer and in the headless CLI. Nodes requiring viewer session services report unavailable on hosts that do not supply them.

## Install

```bash
npm install @ifc-lite/flow-nodes @ifc-lite/flow
```

## Node families

| Family | Nodes | Notes |
|---|---|---|
| `core.*` | number, string, boolean, list, item, first, math, compare, concat, count, sum, filter, wrap, flatten, groupBy, keys, lookup | The complete restructuring set for one keyed level |
| `model.*` | select (IfcOpenShell selector), byType, attribute, property, quantity, related, storey, contains, groupByStorey, groupByType | Reads are memoised against the model revision |
| `table.*` | fromEntities, longFormat, column, groupRows, pivot, rowCount, joinByKey, readCsv, writeCsv, readXlsx, writeXlsx | Typed columns with IFC value types and pset/prop bindings; `joinByKey` reports ambiguous rows and entities instead of taking the first match |
| `viewer.*` | colorize, isolate, select, selection, flyTo | `noop` on a headless host; entities pass through |
| `model.set*` | setProperty, setAttribute | Capability-checked against the actual pset (`model.mutate:<Pset>`) |
| `model.addElement`, `model.delete`, `model.applyTable`, `element.*`, `geometry.point` | element.wall, slab, column, beam, stair, railing | Tracked element authoring (see below); `model.applyTable` writes typed table columns as property mutations, one entity per row keyed by GlobalId |
| `model.openFromSource` | one node | Opens a downloaded IFC file (for example from `documents.download`) as a model on the host |
| `ids.*` | load, lint, validate | IDS loading, linting and model validation |
| `bcf.*`, `documents.*`, `aps.*` | bcf.listTopics, createTopic, addComment; documents.download, queryVersions; aps.token, modelProperties | BCF API, OpenCDE Documents API and Autodesk Platform Services connectors, behind `network.fetch:<host>` grants |
| `http.request`, `speckle.receive` | network | Every request goes through the gated `coreNetworkRequest` (`network.fetch:<host>` grants, https only); `speckle.receive` writes a Speckle model's walls, floors, roofs, columns and beams, and reports what it cannot map |
| `session.*`, `validation.runChecks`, `comparison.runChecks`, `report.*` (buildDocument, exportPdf, importComparisons) | local loading, filename tags, checks, historical reports, documents and PDF artifacts | Require explicit `SessionAutomationHost` services; unavailable on the standard CLI/MCP host |
| `review.snapshot` | one node | Reads Review findings through `FlowHost.review`: the MCP host reads native session captures and supplied historical inputs, the CLI host only supplied `savedAnalysisRuns` / `savedValidationReports` |
| `script.run`, `script.list` | two nodes | JavaScript in the QuickJS sandbox with the sandbox `bim` API, per item or over a whole list |
| `ai.*` (separate `@ifc-lite/flow-nodes/ai` entry) | classify, extract, summarize, propose | Not in `createStandardRegistry`; see below |

## Usage

```ts
import { runFlow, parseFlowDocument } from '@ifc-lite/flow';
import { createStandardRegistry, BROWSER_FEATURES } from '@ifc-lite/flow-nodes';

const registry = createStandardRegistry();
const flowResponse = await fetch('/flows/audit.flow.json');
if (!flowResponse.ok) throw new Error(flowResponse.statusText);
const doc = parseFlowDocument(await flowResponse.text());
const result = await runFlow(doc, { host: { bim }, registry, features: BROWSER_FEATURES });
```

`host.grants` (parsed capabilities from `@ifc-lite/extensions`) gates every node;
omit it only for a trusted caller such as the CLI running a local file.

## Secrets

A string param (or a string inside a `json` param) can reference a host secret
as `{{secret:NAME}}`. The graph must request `secret.read:NAME` in its
`capabilities`, and the host must independently grant that exact request.
`validateSecretReferences(doc, env, hostGrants)` reports an undeclared,
ungranted, or unset reference before any node runs; `resolveSecretValues` and
`interpolateSecrets` substitute the values, and `buildRedactionMap` with
`redactText` / `redactDeep` removes them from output. Only the CLI and MCP
hosts read secrets; in the viewer `BROWSER_FEATURES.secrets` is empty, so such
a graph reports unavailable.

## Stair and railing authoring

`element.stair` and `element.railing` produce specs for the existing tracked
`model.addElement` node. Their PascalCase parameters reuse the canonical SDK
builders; dimensions are storey-local metres. Stair update/removal removes the
uniquely owned parent/flight pair, retaining shared representation leaves and
refusing ambiguous ownership or foreign product references. Unsupported backend
capabilities refuse explicitly. All `model.addElement` updates use the optional
atomic replacement capability, preserving the old graph and tracking entry
on refusal, including a spec-kind change. Reuse a tracking store for keep/update/remove;
public MCP `run_flow` starts fresh tracking on each call.

## Session automation host

The seven standard automation definitions call `host.automation` and pass the
run's `AbortSignal` through every host boundary. Advertise only the backend
features for services actually supplied: `sessionModels`, `modelTags`,
`validationChecks`, `comparisonChecks`, `comparisonReports`, `reportDocuments`
and `pdfArtifacts`. These are deliberately absent from `BROWSER_FEATURES` and
`headlessFeatures()`. Missing services are unavailable, never no-op.

Each boundary enforces its declared grants: `model.create`, `model.read`,
`storage.write:modelTags`, `storage.write:validationReports`,
`storage.write:savedComparisons`, `storage.write:documents` and
`export.create:pdf`. Use exact grants or the capability system's supported
wildcards; declaring a backend feature does not grant write permission.

`ModelSelector` supports qualified file slots, exact original filenames and
normalized tag names. A comparison role must resolve exactly one model. A check
job has a stable `id`, `enabled` flag, embedded or external-slot `source`, optional
`targets` and portable tag-reference bindings. `parseCheckJobs` rejects duplicate
job IDs. `parseTagRules` validates bounded filename rules; overlapping matches
union their tag names.

Validation/comparison nodes return opaque report tokens. `report.buildDocument`
accepts separate validation, rerun-comparison and imported historical tokens;
`report.exportPdf` returns an artifact token. The viewer owns native snapshots,
retention warnings, document preparation, Blob lifetime and explicit download.
Importing completed comparison evidence preserves its original date and does
not rerun a comparison against the loaded models.

## AI nodes

The separate `@ifc-lite/flow-nodes/ai` entry exports `aiNodes` (`ai.classify`, `ai.extract`, `ai.summarize`, `ai.propose`). `ai.propose` is a bounded,
review-required draft over selected finding columns and explicit native
field/value constraints. Its portable `model.changes` output cites captured
rows and expected values, and performs no writes. Current-state validation and
mutation approval remain native host responsibilities. See the
[AI node and checkpoint contract](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/guide/flow.md#ai-nodes-and-review-checkpoints).

## BCF write response boundary

Both create operations enrol the actual resolved bearer, including short literal
and Player values. Successful DTO data, dynamic keys and outward diagnostics
redact raw and JSON-escaped bearer occurrences. The primary `guid` and optional
comment `topic_guid`, `viewpoint_guid` and `reply_to_comment_guid` are validated
before an owned gateway saves the receipt and before any returned receipt is
emitted. A credential-bearing identifier leaves the retained server effect
uncertain; it is never silently renamed or retried. Clean identifier values,
nullable optional relationships and their fixed protocol keys stay exact, even
when a short bearer equals part of a key. Browser intent admission validates a
closed schema and checks credential values and dynamic keys, so a bearer such
as `id` does not reject fixed names such as `topicGuid`. Unknown fields and
credential values, URL credentials and Authorization/Bearer syntax stay refused.
A fixed protocol field name is not server-echoed credential data. Gateway errors preserve the host's refusal
or recovery message as a plain `Error`, without its original class or cause.
Direct sends use dispatch provenance: a preflight denial is definite; a refused
redirect, HTTP 409, HTTP 5xx or missing response remains uncertain and never retries.
Direct remote failures expose only the safe failure class and valid HTTP status;
remote response bodies, detail URLs and error causes are discarded. Known local
preflight diagnostics and gateway refusal/recovery text are retained after
redacting the actual bearer, without carrying their original error cause.

`review.snapshot` is a volatile `model.read` node over a host-provided
Review service. It reads native captured findings, or historical
`savedAnalysisRuns` / `savedValidationReports` passed as params (no native capture
needed). Its optional `after` input sequences the read after an analysis;
its bounded `snapshot` contains actual facts, coverage and producer provenance.
Hosts without a native capture service report the missing
`review` backend capability explicitly. This node does not rerun analysis or
write models, artifacts, publications or decisions. See
[the native Review read contract](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/guide/flow.md#reading-captured-native-review).

## Durable native BCF publication

The Node-only `@ifc-lite/flow-nodes/bcf-publication-node` entry exports
`createNativeBcfWriteGateway({ directory, namespace, secrets })` for
`FlowHost.bcfWrites`. CLI hosts supply it automatically. An immutable,
fsynced intent is claimed before a create; a lost response or interrupted host
blocks the same target and payload across restarts. Bearers are ephemeral;
a payload containing a known run or write token is refused before persistence.
Known credentials are checked in values and dynamic keys; fixed public schema
keys such as `id`, `topicGuid` and `remoteGuid` are protocol names, not credential
data. Strict record and payload decoders still reject those names in an unknown
location. Authorization/token keys and credential URL/Bearer syntax remain
refused, and credential-bearing identifier values remain unsafe.
Every generated journal record is checked against the current known credentials
before publication. A credential that cannot be represented without appearing in
fixed metadata, such as the literal bearer `done`, is refused before the POST.
Fixed schema keys remain valid: bearers `id` and `intent` can use clean payloads
and receipt values. A later generated-value collision, such as a receipt timestamp
matching a known credential, refuses success and leaves the saved intent unresolved
for explicit checked recovery; it never persists that credential or retries.
BCF write nodes also redact the actual resolved bearer from successful server
responses before exposing output ports, including literal and Player tokens.

`list()` inspects one bounded local page. `listPage({cursor, limit})` returns
`{entries,nextCursor?}`; follow every cursor, including empty progress pages. `check(id, { token, networkGrants })` reads the
original HTTPS target with fresh capability grants and records matching GUID
candidates, including trim-equivalent title, description and comment text.
Server-edited or omitted fields cannot prove absence: unmatched objects make
the check unavailable. Only a complete empty enumeration with `confirmFullReadAccess: true` proves absence; the operator asserts complete visibility in the same access scope as the original write. Token presence alone is not proof of visibility. Without the assertion an empty enumeration is unavailable, while matching candidates remain available;
the create protocol supplies no stable client marker for excluding other objects.
It never retries a write. `reconcile(id, guid)` explicitly selects
a checked candidate. `confirmAbsent(id)` explicitly releases an intent only
after the latest complete check proved absence and persisted `fullReadAccessConfirmed: true`. Older markerless absence proofs remain readable but need a fresh asserted check before release. Anonymous genuinely public reads remain supported. No credential or principal identity is persisted. A check alone never
releases an unresolved create. Preserve the journal when an outcome is unknown.

Storage uses a nonempty `IFCLITE_BCF_OUTBOX_DIR` or defaults to `~/.ifc-lite/bcf-outbox`, isolated
by namespace. Filesystems without exclusive hard links or directory fsync
refuse publication. Malformed, oversized, orphaned or observed-growing records also refuse.
Recovery refuses epoch directories whose identity changes during validation,
before acknowledging a receipt or allowing another HTTP write. Preserve the
outbox; if concurrent activity caused the refusal, retry reading after the writer
stops. Unknown writes still need checking and explicit reconciliation, never an
automatic resend. Records are bounded to 256 KiB, with 256 generations per digest and 16 checks
per active immutable epoch. Immutable `v2/<prefix>/<digest>`
storage retains every receipt; 256 buckets each hold at most 4096 never-deleted
digest slots. Capacity refusal precedes sending and leaves existing recovery
readable. Listing streams history and bounds each page to 1000 rows, 5 MiB and
50,000 bounded record-work units; cursors are weakly consistent during concurrent writes. Old flat
journals are refused: preserve them and recover using their original build.
Linux boot/starttime and Windows creation-time queries distinguish process
instances. Unknown owners require `confirmOwnerStopped: true` on `check`, only
after operator verification; observed live instances always block recovery. The browser
continues to use its IndexedDB publication controls and the shared pure
`@ifc-lite/flow-nodes/bcf-publication` error classifier.

Recovery check epochs retain prior immutable files and locate the latest marker
with bounded exponential/binary probes over safe integer identities. Validation
reads the latest epoch and its embedded preceding proof; archived epoch bodies
are retained as evidence, without rereading their full history. An interrupted
check resumes the same reserved check ID with a fresh authorized read. A completed
unavailable check at an epoch boundary permits the next explicit check in a new
epoch, competing with settlement on the same exclusive transition. An empty new
epoch marker preserves the preceding proof. These operations never resend a create.

A native process admits at most 64 concurrent or locally completed sends whose
outcome could not be saved. Completed durable receipts consume no local tracking
slot. At this bound new creates refuse before any effect; checked reconciliation
or confirmed absence releases the retained local completion. No completion
identity is evicted to make room. Reads synchronize the visible receipt or proof's
directory before acknowledging it; an unresolved directory-sync fault refuses
recovery and subsequent creates without discarding the existing record.

## Experimental InfluxDB 2 adapters

The pure TypeScript `@ifc-lite/flow-nodes/influx` entry point shares query
construction, CSV validation and latest-per-series reduction between the
headless recipe and viewer. `queryRequest(selection)` generates Flux for one
numeric field, at most 24 hours and 10,000 samples; it requests one extra sample
so overflow fails explicitly. HTTPS is required except `http://localhost` for
development. `parseInfluxCsv(csv, selection, token)` returns separate history and
latest tables; a response that contains the token is refused. Malformed CSV, error tables, nonnumeric readings, conflicting timestamps
and overflow throw. This is the generated plain-CSV contract, not an arbitrary
annotated Flux parser or an InfluxDB 3 adapter.

`fetchInfluxReadings(selection, token, transport?, signal?)` uses a direct POST
with a 15-second timeout and 2 MiB response limit. It never stores credentials,
follows redirects or exposes upstream error bodies. `redactInfluxError` removes
literal and URL-encoded token occurrences from diagnostics. Callers own secret
entry and lifetime. `matchInfluxSeries(latest, targets, keyOf?)` matches exact `GlobalId`
strings (or the string `keyOf` returns, such as a `Name`) and preserves both multiple-series and multiple-entity ambiguity.

The viewer's Experimental panel calls these adapters directly. It does not run
a secret-bearing Flow graph: `BROWSER_FEATURES.secrets` remains empty.

## License

MPL-2.0
