# @ifc-lite/flow

## 0.11.2

### Patch Changes

- Updated dependencies [[`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd)]:
  - @ifc-lite/encoding@2.7.0

## 0.11.1

### Patch Changes

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Identify a directed cycle without its downstream nodes.
- Updated dependencies [[`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/encoding@2.6.1

## 0.11.0

### Minor Changes

- [#15124](https://github.com/LTplus-AG/ifc-lite/pull/15124) [`51c7e9f`](https://github.com/LTplus-AG/ifc-lite/commit/51c7e9f2ec56b1acdaa722bc6c384894fed1a44e) Thanks [@louistrue](https://github.com/louistrue)! - `runFlow` takes an optional `onError(entry, error)`: it is called with each error entry of the run log that a node, a lane, a failed removal or an abort caused, and with what was thrown. A host can then word the error itself instead of reading the English message. The run result does not change.

## 0.10.1

### Patch Changes

- [#14510](https://github.com/LTplus-AG/ifc-lite/pull/14510) [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c) Thanks [@louistrue](https://github.com/louistrue)! - Remove double type casts, most of them in favour of the checks that already run. No behaviour change.
- Updated dependencies [[`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0)]:
  - @ifc-lite/encoding@2.6.0

## 0.10.0

### Minor Changes

- [#13605](https://github.com/LTplus-AG/ifc-lite/pull/13605) [`cbcb578`](https://github.com/LTplus-AG/ifc-lite/commit/cbcb578af0f5e6f317b32043e20ab4acf85278e1) Thanks [@louistrue](https://github.com/louistrue)! - Bind MCP file outputs and flow checkpoints to retained allowed-root directories so parent swaps, leaf symlinks, and hard-link aliases cannot redirect writes outside the configured roots.
  
  `FileCheckpointStore` now refuses a checkpoint whose path is itself a symbolic link (`ELOOP`), including from `ifc-lite flow-review`; this covers a dangling link at a new checkpoint path too. Point it at the real file instead. A checkpoint write whose new revision is on disk is no longer reported as failed when removing its emptied lock fails afterwards. MCP refuses a checkpoint path that is a FIFO or other non-regular file instead of blocking on it. Replacing an existing MCP output now needs a writable parent directory, because the file is swapped in by rename; in a sticky directory such as `/tmp`, another user's file can no longer be replaced. The replaced file keeps its mode but takes the writer's owner and group, and drops ACLs, extended attributes and other hard links. `bcf_export` and `model_save` now create missing parent folders inside the allowed roots, as the other export tools already did, and an existing FIFO, socket or device is refused as a destination. A read-only destination stays refused, and that now includes a read-only sidecar: a GUID map passed to `model_anonymize` or `model_lod` metadata.

### Patch Changes

- [#13557](https://github.com/LTplus-AG/ifc-lite/pull/13557) [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13648](https://github.com/LTplus-AG/ifc-lite/pull/13648) [`081c4a6`](https://github.com/LTplus-AG/ifc-lite/commit/081c4a6583c47ca2184d4c863bedb2128f3cff2d) Thanks [@louistrue](https://github.com/louistrue)! - Require independent invocation or digest-bound host grants before Flow documents can read environment secrets or use requested network destinations. Flow content digests now keep a JSON `__proto__` key as data instead of dropping it.
  
  Migration: a graph that declares `secret.read` or `network.fetch` no longer runs on its own declaration. `ifc-lite flow run`/`resume` exit 1 and `flow validate` exits 2 until each request is passed as `--grant secret.read:NAME` / `--grant network.fetch:HOST`. MCP `run_flow` and its checkpoint resume return PERMISSION_DENIED, and `describe_flow` reports the affected nodes unavailable, until the server starts with `--flow-grant DIGEST=CAPABILITY`; compute DIGEST from the reviewed graph with `ifc-lite flow digest <graph> [--input k=v]...` (`@ifc-lite/cli`). A graph or input containing a JSON `__proto__` key gets a new digest, so a checkpoint saved for one before the upgrade will not resume. Grants are exact: a wildcard or hostless `network.fetch` request can no longer be granted, so such graphs must name their hosts. In `@ifc-lite/flow-nodes`, `validateSecretReferences` and `resolveSecretValues` take a required host-grants argument and `usableSecretNames` a required second one.
- Updated dependencies [[`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1)]:
  - @ifc-lite/encoding@2.5.1

## 0.9.1

### Patch Changes

- Updated dependencies [[`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75)]:
  - @ifc-lite/encoding@2.5.0

## 0.9.0

### Minor Changes

- [#11262](https://github.com/LTplus-AG/ifc-lite/pull/11262) [`c7615d0`](https://github.com/LTplus-AG/ifc-lite/commit/c7615d02921fada12dec05c21693b88154d44289) Thanks [@louistrue](https://github.com/louistrue)! - Allow hosts to reserve a review checkpoint, persist its start before applying effects, and recover expired unused reservations with their approval intact.

## 0.8.0

### Minor Changes

- [#9540](https://github.com/LTplus-AG/ifc-lite/pull/9540) [`94ca2db`](https://github.com/LTplus-AG/ifc-lite/commit/94ca2db4d6a13771a837cc9d342729ca9cfaefc6) Thanks [@louistrue](https://github.com/louistrue)! - Reclaim stale checkpoint locks only after the owner PID is confirmed absent or its recorded boot/process-start identity proves that the PID was reused; preserve active writers and diagnose ownerless legacy locks.
  
  Owner names now include hostname and process birth/boot identity so reused PIDs do not permanently pin locks. Old live or unverifiable owners emit a diagnostic including the lock path. A denied liveness probe (including EPERM) preserves the lock. Recovery is local to one host/PID namespace; foreign-host records are refused. Old retired local candidates left during lock setup are cleaned without recursive deletion, while unknown and active entries remain protected.
  
  The checkpoint lock protocol changes from an exclusive file to an owner-tagged directory. All writers sharing a checkpoint directory must be upgraded together; do not mix old and new writers. Old writers do not understand the new directory ownership/recovery protocol. New writers refuse legacy lock files with an actionable error and never remove them automatically. Stop and verify all writers before manually removing a legacy lock. This protocol/behavior change is a minor release for the 0.x package.

## 0.7.1

### Patch Changes

- Updated dependencies [[`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7)]:
  - @ifc-lite/encoding@2.4.0

## 0.7.0

### Minor Changes

- [#7544](https://github.com/LTplus-AG/ifc-lite/pull/7544) [`96fb15a`](https://github.com/LTplus-AG/ifc-lite/commit/96fb15a4354da15452cc3870bfb7a7938b021f33) Thanks [@louistrue](https://github.com/louistrue)! - Allow nodes to declare pure parameter-dependent host requirements. Resolve defaults and Player inputs consistently, reject unsupported dynamic prerequisites before earlier graph effects, and preserve static-only runtime checks and validated reviewed resumes.

## 0.6.0

### Minor Changes

- [#7038](https://github.com/LTplus-AG/ifc-lite/pull/7038) [`a11f9c6`](https://github.com/LTplus-AG/ifc-lite/commit/a11f9c6cbbff770b19edc013c67e1816517aebcb) Thanks [@louistrue](https://github.com/louistrue)! - Reviewed pause/resume for Flow runs ([#6923](https://github.com/LTplus-AG/ifc-lite/issues/6923)). A node may declare `review: 'required'`; a run stops downstream of its proposal (`NodeStatus` `review` and `paused`, `RunResult.review`) and continues with `RunOptions.resume`, which restores completed nodes (`restored`) without executing them again. Portable review checkpoints in the new `@ifc-lite/flow/checkpoint` entry (`createCheckpoint`, `resumeOutputs`, `checkpointProposal`, `graphDigest`) and their lifecycle: `approveCheckpoint` by proposal digest, `rejectCheckpoint`, `claimCheckpoint` with graph and source digest checks, `finishCheckpoint`, `recoverCheckpoint`, `parseCheckpoint`, and compare-and-swap `updateCheckpoint` over a `CheckpointStore`. `RunResult` gains the required `review` list. `topologicalOrder` and `FlowCycleError` moved to their own module; the package exports are unchanged.

- [#7083](https://github.com/LTplus-AG/ifc-lite/pull/7083) [`4b17e29`](https://github.com/LTplus-AG/ifc-lite/commit/4b17e29c730cb04a4012ed871139b70eb640f191) Thanks [@louistrue](https://github.com/louistrue)! - Enable explicitly configured AI Flow runs in MCP with durable pending artifacts and a separate digest-approved `resume_flow` call. Continuations recheck graph, native effective model state, current scope and the original root budget, then consume one disk CAS claim. Share the existing compatible provider transport and file checkpoint store with the CLI through separate package entries.

## 0.5.0

### Minor Changes

- [#6618](https://github.com/LTplus-AG/ifc-lite/pull/6618) [`b13abd0`](https://github.com/LTplus-AG/ifc-lite/commit/b13abd0ef9f6419050f7a2496aa6874a02ef0276) Thanks [@louistrue](https://github.com/louistrue)! - Add portable Flow v2 local file slots and viewer-hosted session automation nodes for checks, retained report documents and PDF artifacts. Refuse missing automation services before headless execution.

## 0.4.1

### Patch Changes

- Updated dependencies [[`9828849`](https://github.com/LTplus-AG/ifc-lite/commit/9828849515862f0649f31a6433a5870e77249709)]:
  - @ifc-lite/encoding@2.3.0

## 0.4.0

### Minor Changes

- [#5446](https://github.com/LTplus-AG/ifc-lite/pull/5446) [`e40213f`](https://github.com/LTplus-AG/ifc-lite/commit/e40213f0806bf40fcbd1a93bce68fb7ad791bcef) Thanks [@louistrue](https://github.com/louistrue)! - Add outbound network requests and environment secrets to flow graphs ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) phases 3.3/3.5), deny-by-default throughout.
  
  `@ifc-lite/extensions` gains a `secret` capability scope: `secret.read:<NAME>` grants a graph read access to one named env var, with a strict exact-match target (`[A-Z][A-Z0-9_]*`, no glob, no universal wildcard) — the one capability target grammar stricter than the general pattern grammar.
  
  `@ifc-lite/sandbox` gains `bim.network.fetch`, gated by a new `network` permission (off by default) plus an exact-host allow-list re-checked on every call against the running graph's actual `network.fetch:<host>` grants. Requests are restricted to `https:`, matched against `new URL(url).hostname` (never the raw URL string, so userinfo/suffix spoofing is rejected by construction), refuse every redirect, cap the response body mid-stream, enforce a combined timeout/abort signal, and strip `Host`/`Cookie`/hop-by-hop headers. The core request logic (`network-request.ts`) is the single implementation shared by the sandbox bridge and the new `HttpRequest` flow node.
  
  `@ifc-lite/flow-nodes` gains the `http.request` node and a `secrets.ts` module: a node param may reference `{{secret:NAME}}`, validated against the graph's declared `secret.read:<NAME>` capabilities and the real environment BEFORE a run starts (an undeclared or unset reference is a validation error, never a silently empty string), then substituted into a throwaway copy of the document. Every resolved secret at least 6 characters long is redacted (`<secret:NAME>`) from run logs, node outputs, and errors — applied at the outer boundary, so a secret that comes back inside a fetched response body is still caught.
  
  Secrets resolve from `process.env` ONLY in `ifc-lite flow run` (`@ifc-lite/cli`) and MCP's `run_flow` (`@ifc-lite/mcp`), which now also redact their `--json`/tool-result output. The viewer's `HostFeatures.secrets` stays always-empty (the browser has no `process.env`), so a graph referencing a secret is reported `unavailable` before it runs, not mid-run; `HostFeatures.network` is `true` there too, so `http.request` runs subject to the browser's own CORS enforcement, surfacing a blocked cross-origin request as an explicit CORS-likely error rather than a silent empty result.
  
  `@ifc-lite/flow` now owns the `{{secret:NAME}}` grammar (`referencedSecrets`, `replaceSecretRefs`), and `checkAvailability` reports a node whose params reference a secret the host lacks as `unavailable`, so `flow validate` no longer calls such a graph runnable.

- [#5928](https://github.com/LTplus-AG/ifc-lite/pull/5928) [`4c7bd47`](https://github.com/LTplus-AG/ifc-lite/commit/4c7bd47e5e8c9bf62d88af6260cc6384a77e0cdf) Thanks [@louistrue](https://github.com/louistrue)! - A Script node that calls `bim.network.fetch` is no longer served a stale memoised result on a rerun ([#5634](https://github.com/LTplus-AG/ifc-lite/issues/5634)). `NodeRunContext` gains an optional `markVolatile()`: a node calls it when a run's result came from outside the graph, and the scheduler then does not memoise that run. `script.run` / `script.list` call it only when the evaluation actually sent a request, so a script that never touches the network stays memoised. The sandbox's `SandboxConfig.network` accepts a `transport`, and the Script node now routes `bim.network.fetch` through the host's `networkTransport`, as `HttpRequest` already did.

## 0.3.0

### Minor Changes

- [#5359](https://github.com/LTplus-AG/ifc-lite/pull/5359) [`94324e2`](https://github.com/LTplus-AG/ifc-lite/commit/94324e2a69a6cf41cf23488ccdc56b2b7d2c069f) Thanks [@louistrue](https://github.com/louistrue)! - Add `describe_flow` and `run_flow` MCP tools ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) Phase 4.3): agents can now discover and execute a `.flow.json` graph headlessly through MCP, exactly as `ifc-lite flow run` does. `describe_flow` returns a graph's declared inputs/outputs with types and registry-aware wiring diagnostics (`validateFlowWiring`, not just the registry-free `parseFlowDocument`) without throwing on an invalid graph. `run_flow` executes a graph against a loaded model, rejects `inputs` keys naming no declared parameter, and reports the run status plus a summary of tracked writes. `@ifc-lite/flow` gains `describeFlowIO`, `resolveDeclaredParam`, `unknownInputKeys`, and `declaredInputKeys` — the introspection/input-validation helpers now shared between `@ifc-lite/cli`'s `flow` command and the new MCP tools, so the two callers cannot independently drift on what counts as a declared parameter.

### Patch Changes

- [#5240](https://github.com/LTplus-AG/ifc-lite/pull/5240) [`46f79e3`](https://github.com/LTplus-AG/ifc-lite/commit/46f79e38649c6d78753587aeaefbf3d5bbef0d95) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a tracked node whose `NodeDef` has no `remove` hook reporting vanished elements as removed and dropping their entries from the tracking store, orphaning them in the model with no way to retry. The scheduler now warns, counts them as not removed, and retains their entries, matching how the orphan sweep already handles this case.

## 0.2.0

### Minor Changes

- [#5233](https://github.com/LTplus-AG/ifc-lite/pull/5233) [`04b5467`](https://github.com/LTplus-AG/ifc-lite/commit/04b54673aa1a888ebf8f5d2f48b27558d3e6c4f0) Thanks [@louistrue](https://github.com/louistrue)! - Make the Flow Script node usable over a list, and give its source a real editor.
  
  `ParamKind` gains `'code'` (with an optional `language`), which tells a host that the parameter needs a multi-line editor rather than the single-line `<input>` a `'string'` gets. `script.run`'s `code` parameter now declares it. The value is still a plain string, so a host without a code editor degrades to the string field.
  
  **Fixed: a Script node laced over a list only ever computed its first lane.** Every lane shares one sandbox and QuickJS evaluates a program in the *global* lexical scope, so the second lane's `const inputs = …` — and any `const` in the user's own code — threw "redeclaration of 'x'". The lane error was logged and that lane yielded `null`, which a downstream `core.filter` reads as a legitimate answer, so a per-element script silently produced wrong results for every element but the first. The source is now evaluated through a direct `eval` inside a function, giving each lane its own variable environment while keeping both contract points: `inputs` in scope, and the last expression as the value.
  
  New node `script.list` ("Script (list)"): the same sandbox with `list` ports instead of `item` ports, so the code sees whole lists and returns an array. Sorting, ranking, top-N and de-duplication are not expressible per element; they are three lines here. A result that is not an array is rejected rather than handed to a list port.

- [#5168](https://github.com/LTplus-AG/ifc-lite/pull/5168) [`0ee73f7`](https://github.com/LTplus-AG/ifc-lite/commit/0ee73f70b0aa08c811e37fe3b2c20fe176d3d8f1) Thanks [@louistrue](https://github.com/louistrue)! - New package: keyed-data graph runtime — `Item`/`List`/`Group`/`Table` values, ports that declare `item`/`list`/`group` access with key-matched lifting and lacing, a memoised scheduler with a structured run log, `*.flow.json` documents with validation and migrations, and element tracking: tracked nodes get create / update / keep per lane against a persisted set, vanished lanes are removed, sets whose node was deleted from the graph are removed on the next run, and GlobalIds derive from a user-visible tracking key.
