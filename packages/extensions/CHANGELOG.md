# @ifc-lite/extensions

## 0.14.3

### Patch Changes

- [#15320](https://github.com/LTplus-AG/ifc-lite/pull/15320) [`3fa84d8`](https://github.com/LTplus-AG/ifc-lite/commit/3fa84d82fc97a88e521b367ffb946aa23d268451) Thanks [@louistrue](https://github.com/louistrue)! - Expose project length, area and volume units via `bim.model.units(modelId?)` (returning `{ symbol, siScale }` or `{ unresolved: true }` per dimension). Resolve owning-project units in multi-project STEP files, mass and time units in single and federated models, and IFCX stated quantity units without a mutation view. Preserve `explicitUnit`, `explicitUnitSiScale` and `explicitUnitUnresolved` on quantities returned by `bim.query.quantities()`.
  
  When the project length unit changes during a session, CSV export recalculates the conversion for derived lengths using the new unit if it is readable. Derived areas and volumes become unresolved. Changing only the area or volume unit makes only the corresponding derived quantities unresolved.
  
  In a STEP file with multiple projects, a new element in the second project may use the first project's length unit. If the units differ, the exported length can be scaled incorrectly.
  
  Add optional host-side `targetUnits`, `quantityColumns` (`nameIncludes`, `maxColumns`, `includeOpeningDimensions`), and `onWarnings` on `ExportCsvOptions`, plus optional `QueryBackendMethods.entityUnits(ref)` for per-entity owning-project units (leaving existing `bim.export.csv()` callers byte-identical and falling back to `model.units(modelId)` when `entityUnits` is absent). Planned quantity columns scan all exported entities on the host without re-parsing header text, disambiguate colliding unit symbols by SI scale (such as `(ton, 907.18474 kg)`), keep readable zeros (`0`) and opening-only Door/Window `OverallWidth`/`OverallHeight` fallbacks, and report unreadable, mixed-unit, or `maxColumns`-truncated columns via `onWarnings` (and sandbox script logs).

## 0.14.2

### Patch Changes

- [#15313](https://github.com/LTplus-AG/ifc-lite/pull/15313) [`7eac730`](https://github.com/LTplus-AG/ifc-lite/commit/7eac73074eff025c2c90b1cc073f2afde64341bf) Thanks [@louistrue](https://github.com/louistrue)! - `ExtensionRuntime.disposeAll()` now continues disposing the remaining active extension sandboxes when one sandbox fails to dispose, instead of leaving later extensions active across a restart ([#15240](https://github.com/LTplus-AG/ifc-lite/issues/15240)). A single failure is still thrown directly; multiple failures are surfaced together in an `AggregateError`.

- [#15294](https://github.com/LTplus-AG/ifc-lite/pull/15294) [`b196318`](https://github.com/LTplus-AG/ifc-lite/commit/b196318f4eefde227a0ce38dbd4be42fb9a5049f) Thanks [@louistrue](https://github.com/louistrue)! - Speed up restoring large action and audit logs at startup by trimming directly to the retained tail instead of shifting evicted entries one by one.

## 0.14.1

### Patch Changes

- [#13986](https://github.com/LTplus-AG/ifc-lite/pull/13986) [`de3ba1d`](https://github.com/LTplus-AG/ifc-lite/commit/de3ba1ded61d75c7287d5ecc5fd12a3836ae60af) Thanks [@louistrue](https://github.com/louistrue)! - Match exact network.fetch host grants case-insensitively and accept DNS labels beginning with digits. The viewer requires separate approval for each requested host on each run.

- [#14019](https://github.com/LTplus-AG/ifc-lite/pull/14019) [`01859c9`](https://github.com/LTplus-AG/ifc-lite/commit/01859c993d05d98973e7e6569d935eadcbe915b2) Thanks [@louistrue](https://github.com/louistrue)! - Narrow extension inputs through the existing validators, use the Yjs and proj4 declarations directly, and document how storage and socket cleanup handle failures.

## 0.14.0

### Minor Changes

- [#12932](https://github.com/LTplus-AG/ifc-lite/pull/12932) [`ccb8d60`](https://github.com/LTplus-AG/ifc-lite/commit/ccb8d60dc8fd5cd85a5823a2a11aea9bbb099ceb) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded, fuel-metered, memory-capped RDF/SPARQL/SHACL rule evaluation for extensions (`semantic.evaluate` capability, `bim.semantic.evaluate()` sandbox bridge, `@ifc-lite/wasm/semantic` metered Oxigraph WebAssembly payload, bounded SHACL-to-SPARQL compiler and runner in `@ifc-lite/semantic`, and a disposable Web Worker runner in `@ifc-lite/viewer`).

### Patch Changes

- [#13266](https://github.com/LTplus-AG/ifc-lite/pull/13266) [`f15d032`](https://github.com/LTplus-AG/ifc-lite/commit/f15d032ac96f06992497f6b361284d901415804b) Thanks [@louistrue](https://github.com/louistrue)! - Release the redundant compressed LAZ buffer after opening and report decoder cleanup failures. Preserve error details in collaboration and extension recovery, reject malformed MCP bridge frames, and clarify the types and cleanup paths used by queries and server polling.

- [#13557](https://github.com/LTplus-AG/ifc-lite/pull/13557) [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#12041](https://github.com/LTplus-AG/ifc-lite/pull/12041) [`6b45973`](https://github.com/LTplus-AG/ifc-lite/commit/6b45973e9cd74bfc4ed77430ef04cd966bd9fde5) Thanks [@louistrue](https://github.com/louistrue)! - The extension authoring prompt lists `puzzle` instead of `sparkles` among the icon keys, and names the default the viewer now draws for an unknown key: a puzzle piece. A manifest saved with `sparkles` still resolves.

- [#13422](https://github.com/LTplus-AG/ifc-lite/pull/13422) [`faf9c47`](https://github.com/LTplus-AG/ifc-lite/commit/faf9c477d435685bb12c06e6cb83bf0cdbd520d6) Thanks [@louistrue](https://github.com/louistrue)! - Decompose test expectation helpers and remove internal type casts
- Updated dependencies [[`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1)]:
  - @ifc-lite/regex-guard@0.3.1

## 0.13.0

### Minor Changes

- [#12448](https://github.com/LTplus-AG/ifc-lite/pull/12448) [`3c22a74`](https://github.com/LTplus-AG/ifc-lite/commit/3c22a746c353155c3b82bb3e62765941716f2d3c) Thanks [@louistrue](https://github.com/louistrue)! - Enable the viewer extension sandbox's existing network bridge for installed `network.fetch` grants. The bridge checks every requested host and refuses redirects.

### Patch Changes

- [#12425](https://github.com/LTplus-AG/ifc-lite/pull/12425) [`aec2897`](https://github.com/LTplus-AG/ifc-lite/commit/aec289770a2ffaaac560050f4f52131a64748102) Thanks [@louistrue](https://github.com/louistrue)! - Let viewer extension commands with `model.read` validate IDS XML against the active IFC model. The sandbox returns the validation report with overall counts and failing entity details.

- [#12449](https://github.com/LTplus-AG/ifc-lite/pull/12449) [`2630abe`](https://github.com/LTplus-AG/ifc-lite/commit/2630abef38182a8589632956772926b6b84b8c5e) Thanks [@louistrue](https://github.com/louistrue)! - Expose read-only element bounds to viewer extension commands under the existing `model.read` grant. `bim.model.bounds` accepts a model-scoped entity reference and reports the placed world box in IFC Z-up metres.

## 0.12.0

### Minor Changes

- [#8257](https://github.com/LTplus-AG/ifc-lite/pull/8257) [`af23dac`](https://github.com/LTplus-AG/ifc-lite/commit/af23dac7f84b3bdcc2a179359521600406e07c4e) Thanks [@louistrue](https://github.com/louistrue)! - Layer authority, step 2 of the authority spec (`docs/architecture/layer-prs/12-authority.md`). `parseCharter` validates an `ifclite::authority` responsibility map: roles mapped to principals, and rules mapping attribute selectors such as `model.mutate:Pset_WallCommon.FireRating@IfcWall*` to a role. Two equally specific rules that can govern the same attribute for different roles are rejected as `ambiguous_authority`. `findGoverningRule` picks the most specific rule for an attribute. `resolveAttribute` is the pure §12.5 resolution: given an attribute's opinions, it returns the state (`agreed`, `divergent`, `unconfirmed`, `authority-split`, `contested` or `authoritative`), the opinion to show, and the dissenting opinions. Also available from `@ifc-lite/extensions/authority`. Scope-claim selector constraints are now parsed into a prototype-free record, so a constraint named `constructor` or `__proto__` is an ordinary key.

## 0.11.0

### Minor Changes

- [#7039](https://github.com/LTplus-AG/ifc-lite/pull/7039) [`0e2f612`](https://github.com/LTplus-AG/ifc-lite/commit/0e2f612fe205f08ab10314abd95f0319dba2cba5) Thanks [@louistrue](https://github.com/louistrue)! - Flow AI nodes with native CLI reviewed pause/resume ([#6923](https://github.com/LTplus-AG/ifc-lite/issues/6923)). Viewer approval controls ship in the next layer; MCP reports AI nodes as unavailable.
  
  - `@ifc-lite/flow-nodes`: new `@ifc-lite/flow-nodes/ai` entry with `ai.classify`, `ai.summarize` and `ai.extract`, which call the host's `FlowHost.ai` service, spend the run's root budget, validate every key, label, citation and span the model returns, report coverage, and pause the run for review.
  - `@ifc-lite/extensions`: the capability catalogue lists `network.ai` (send graph data to the host's AI model provider, red).
  - `@ifc-lite/cli`: `flow run --checkpoint`, `flow review --approve <digest> | --reject` and `flow resume`, with an OpenAI-compatible AI service configured by `IFC_LITE_AI_MODEL` / `IFC_LITE_AI_API_KEY` / `IFC_LITE_AI_BASE_URL` and a per-run budget (`--ai-max-requests`, `--ai-max-output-tokens`). A paused run exits 3.
  - `@ifc-lite/mcp`: `describe_flow` / `run_flow` report AI nodes as unavailable on this host instead of as unknown types.

## 0.10.1

### Patch Changes

- [#6237](https://github.com/LTplus-AG/ifc-lite/pull/6237) [`632d6f1`](https://github.com/LTplus-AG/ifc-lite/commit/632d6f1195453b76cc29c4ca3a0f1a7e743bd653) Thanks [@louistrue](https://github.com/louistrue)! - Author openings and wall-hosted doors and windows into a loaded model. `@ifc-lite/create` adds `addOpeningToStore` (an `IfcOpeningElement` plus `IfcRelVoidsElement` cut into an existing `IfcWall` or `IfcSlab`, relative to the host's placement, with the cut depth taken from the host's Body thickness by default), `addHostedDoorToStore` and `addHostedWindowToStore` (the opening plus an `IfcDoor` or `IfcWindow` placed in it and linked by `IfcRelFillsElement`), and `resolveHostAnchor`, which reads the host's placement, storey and body bounds from the file and the mutation overlay. Scripts reach them as `bim.store.addOpening`, `bim.store.addHostedDoor` and `bim.store.addHostedWindow` in the SDK, the CLI, the viewer and the sandbox. MCP throws for these, as it does for the other builders. The exported file meshes with the void cut into the host wall.

- [#6243](https://github.com/LTplus-AG/ifc-lite/pull/6243) [`fe7f513`](https://github.com/LTplus-AG/ifc-lite/commit/fe7f5130cb1d1d84a694b98f11b734d9ed74e28e) Thanks [@louistrue](https://github.com/louistrue)! - Author type objects and materials into a loaded model.
  
  `@ifc-lite/create` adds:
  - `addElementTypeToStore`: any `IfcElementType` subtype, with its attribute layout and enumeration values read from the model's schema, so IFC2X3, IFC4 and IFC4X3 each get a valid record.
  - `assignTypeInStore`: `IfcRelDefinesByType`. It extends the type's relationship and moves an occurrence off a previous type.
  - `addMaterialToStore`, `addMaterialLayerSetToStore` and `addMaterialLayerSetUsageToStore`: layer thicknesses and offsets are given in metres and converted to the model's length unit.
  - `assignMaterialInStore`: `IfcRelAssociatesMaterial`. It replaces an object's previous association.
  - `resolveAuthoringAnchor`, `readRelatedLists`, `liveEntityType` and `liveEntityConforms` (whether a live entity is of a schema class or SELECT).
  
  Scripts reach them as `bim.store.addElementType`, `assignType`, `addMaterial`, `addMaterialLayerSet`, `addMaterialLayerSetUsage` and `assignMaterial`. A wall given a layer set usage this way exports, parses back with its layers, and meshes as one slice per layer.
- Updated dependencies [[`36fcb46`](https://github.com/LTplus-AG/ifc-lite/commit/36fcb4614d66a4d2fc57ae0efdcb7c8edba4d3d1)]:
  - @ifc-lite/regex-guard@0.3.0

## 0.10.0

### Minor Changes

- [#5446](https://github.com/LTplus-AG/ifc-lite/pull/5446) [`e40213f`](https://github.com/LTplus-AG/ifc-lite/commit/e40213f0806bf40fcbd1a93bce68fb7ad791bcef) Thanks [@louistrue](https://github.com/louistrue)! - Add outbound network requests and environment secrets to flow graphs ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) phases 3.3/3.5), deny-by-default throughout.
  
  `@ifc-lite/extensions` gains a `secret` capability scope: `secret.read:<NAME>` grants a graph read access to one named env var, with a strict exact-match target (`[A-Z][A-Z0-9_]*`, no glob, no universal wildcard) — the one capability target grammar stricter than the general pattern grammar.
  
  `@ifc-lite/sandbox` gains `bim.network.fetch`, gated by a new `network` permission (off by default) plus an exact-host allow-list re-checked on every call against the running graph's actual `network.fetch:<host>` grants. Requests are restricted to `https:`, matched against `new URL(url).hostname` (never the raw URL string, so userinfo/suffix spoofing is rejected by construction), refuse every redirect, cap the response body mid-stream, enforce a combined timeout/abort signal, and strip `Host`/`Cookie`/hop-by-hop headers. The core request logic (`network-request.ts`) is the single implementation shared by the sandbox bridge and the new `HttpRequest` flow node.
  
  `@ifc-lite/flow-nodes` gains the `http.request` node and a `secrets.ts` module: a node param may reference `{{secret:NAME}}`, validated against the graph's declared `secret.read:<NAME>` capabilities and the real environment BEFORE a run starts (an undeclared or unset reference is a validation error, never a silently empty string), then substituted into a throwaway copy of the document. Every resolved secret at least 6 characters long is redacted (`<secret:NAME>`) from run logs, node outputs, and errors — applied at the outer boundary, so a secret that comes back inside a fetched response body is still caught.
  
  Secrets resolve from `process.env` ONLY in `ifc-lite flow run` (`@ifc-lite/cli`) and MCP's `run_flow` (`@ifc-lite/mcp`), which now also redact their `--json`/tool-result output. The viewer's `HostFeatures.secrets` stays always-empty (the browser has no `process.env`), so a graph referencing a secret is reported `unavailable` before it runs, not mid-run; `HostFeatures.network` is `true` there too, so `http.request` runs subject to the browser's own CORS enforcement, surfacing a blocked cross-origin request as an explicit CORS-likely error rather than a silent empty result.
  
  `@ifc-lite/flow` now owns the `{{secret:NAME}}` grammar (`referencedSecrets`, `replaceSecretRefs`), and `checkAvailability` reports a node whose params reference a secret the host lacks as `unavailable`, so `flow validate` no longer calls such a graph runnable.

## 0.9.0

### Minor Changes

- [#5431](https://github.com/LTplus-AG/ifc-lite/pull/5431) [`1909a6a`](https://github.com/LTplus-AG/ifc-lite/commit/1909a6ac6b9934c8793b6e6be8f80dfece3fd44e) Thanks [@louistrue](https://github.com/louistrue)! - Add `contributes.flows` ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) Phase 4.2): an extension bundle can now ship one or more flow graphs (`*.flow.json`), each declared as `{ id, name, description?, path }` and cross-referenced against the bundle's file list, the same way `contributes.exporters[].handler` is. No `manifestVersion` bump: the contributions validator ignores keys it does not know, so an older host skips `flows` and loads the rest of the extension, and a bump would only have made newly authored bundles, flows or not, unloadable in older viewers. The actual `FlowDocument` content (parse + `validateFlowWiring` + capability bounding against the extension's grants) is resolved host-side, since `@ifc-lite/extensions` does not depend on `@ifc-lite/flow` — see `apps/viewer/src/services/extensions/host-flows.ts`.
  
  `normaliseBundlePath` is exported: the one mapping from a manifest path to its bundle file key (forward slashes, no leading `./`), shared by the loader, the cross-reference validator and host-side lookups.

## 0.8.0

### Minor Changes

- [#4999](https://github.com/LTplus-AG/ifc-lite/pull/4999) [`b399a49`](https://github.com/LTplus-AG/ifc-lite/commit/b399a49cbccc0456eae50cc50521674336632d1a) Thanks [@louistrue](https://github.com/louistrue)! - Expose stable capability and SDK compatibility reason identifiers alongside the existing English diagnostic fields, so UI consumers can localize explanations without losing useful log and prompt text.

## 0.7.0

### Minor Changes

- [#4505](https://github.com/LTplus-AG/ifc-lite/pull/4505) [`1878436`](https://github.com/LTplus-AG/ifc-lite/commit/1878436f58d4b11b8cd69ea4d544373ca375b9eb) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Bound how long a bundle test's `expect.regex` matcher can run instead of leaving it unbounded on whatever thread calls it. `runBundleTests` now accepts an optional `evaluateRegex` hook; the viewer wires it to a Worker with a timeout so a pathological pattern that slips past the existing length-cap and shape-heuristic guards terminates instead of hanging the main UI thread, reachable via "Run tests" and the repair queue's "Run check". CLI and other existing callers are unaffected — omitting the hook keeps the prior synchronous, in-process check.
  
  A rejection that isn't a genuine invalid-pattern `SyntaxError` (a worker timeout, a disposed client, a worker that failed to start) now reports as "regex: evaluation failed", distinct from "regex: invalid pattern" — previously every such rejection was mislabeled as the author's pattern being malformed. In the viewer, if the regex worker itself can't be started (a CSP blocking module workers, or no `Worker` at all), `expect.regex` checks now fall back to the same synchronous in-process evaluation used before [#4482](https://github.com/LTplus-AG/ifc-lite/issues/4482), rather than failing every check; the pattern length cap and catastrophic-backtracking shape heuristic still run unconditionally before either evaluator, so that fallback loses only the timeout bound and main-thread eviction, not those guards.

## 0.6.1

### Patch Changes

- [#4335](https://github.com/LTplus-AG/ifc-lite/pull/4335) [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Guard every place a caller-supplied regex pattern is compiled and run against untrusted input, closing a ReDoS (catastrophic-backtracking) hole: an IDS document's `xs:pattern` facet (four sites — the constraint matcher, the entity-type resolver, and two schema-audit sites in `@ifc-lite/ids`) and the viewer's bulk-edit "Name Pattern (Regex)" field (`@ifc-lite/mutations`'s `BulkQueryEngine.select`).
  
  New `@ifc-lite/regex-guard` package: a single shared guard (`assertGuardedRegexPattern`, `compileGuardedRegex`, `hasCatastrophicBacktrackingShape`) rejects a pattern over 256 characters or shaped like a known catastrophic-backtracking construct (`(a+)+`, `(.*)*`, …) before it is ever compiled. `@ifc-lite/extensions`'s bundle-test runner, which already had its own copy of this exact check, now imports the shared implementation instead of carrying a second one.
  
  A rejected pattern surfaces as a visible failure, not a silent non-match: an IDS specification whose pattern is rejected reports `status: 'fail'` with an `error` message (new optional field on `IDSSpecificationResult`) instead of reading as passing or not-applicable; the schema audit reports a new `E_REGEX_UNSAFE` issue; `BulkQueryEngine.select` and the entity-type resolver throw `UnsafeRegexPatternError`.
  
  This is a heuristic, not a complete defence — see the package's doc comment for what it does not catch.
- Updated dependencies [[`de30321`](https://github.com/LTplus-AG/ifc-lite/commit/de303215ad631d54069067682f443ef33d7d37f3), [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612)]:
  - @ifc-lite/regex-guard@0.2.0

## 0.6.0

### Minor Changes

- [#3487](https://github.com/LTplus-AG/ifc-lite/pull/3487) [`843aefb`](https://github.com/LTplus-AG/ifc-lite/commit/843aefb9333ae1ad2af24a26fdec889b83de48ed) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the "Promote to tool" capability inference under-granting real `bim.viewer` and `bim.store` mutations.
  
  `INFERENCE_CATALOGUE` in `src/inference/catalogue.ts` documents itself as kept in sync with `@ifc-lite/sandbox`'s `NAMESPACE_SCHEMAS`, and `inferCapabilities`'s own design rules say to never under-grant: if the inferred capability is wrong, an extension should fail to run rather than run with a capability it was never reviewed for. Two gaps of the same shape — a real, state-mutating bridge method missing from the catalogue and falling through to a read-only default:
  
  - `bim.viewer`: `colorizeAll`, `resetColors`, `resetVisibility` (`packages/sandbox/src/bridge-viewer.ts`) had no entry in the `viewer` namespace's `methods` overrides, so calling them inferred only `viewer.read` instead of `viewer.colorize`/`viewer.isolate`. A script whose only viewer call was `bim.viewer.resetColors()` would have its capability grant pre-filled as read-only on the promote review screen while actually able to mutate colors/visibility at runtime.
  - `bim.store` (`packages/sandbox/src/bridge-store.ts`) is entirely document-level edits — `addEntity`, `removeEntity`, `setPositionalAttribute`, and ten `addWall`/`addSlab`/... element helpers — but the namespace had no `methods` overrides at all, so every one of them inferred the namespace default `model.read`. A script that only called `bim.store.addWall(...)` would be offered a read-only grant for a call that creates a new entity.
  
  `colorizeAll`/`resetColors` now map to `viewer.colorize` and `resetVisibility` to `viewer.isolate`. The `addEntity`/`addColumn`/`addWall`/`addSlab`/`addBeam`/`addDoor`/`addWindow`/`addSpace`/`addRoof`/`addPlate`/`addMember` methods now map to `model.create`, `removeEntity` to `model.delete`, and `setPositionalAttribute` to the wildcard `model.mutate:*` (mirroring how the `mutate` namespace already treats an unstructured attribute edit).
  
  Two state-changing bridge methods are still left at their namespace's read-only default and are not changed here, because the capability catalogue has no scope that fits either: `bim.model.loadIfc` (`packages/sandbox/src/bridge-model.ts`) loads a file into the viewer but infers `model.read`, and `bim.viewer.select` (`packages/sandbox/src/bridge-viewer.ts`) writes viewer selection state but infers `viewer.read`. Closing those needs a new capability, which extensions would have to declare in their manifest, so it is a change to the manifest contract rather than to this catalogue.

- [#3488](https://github.com/LTplus-AG/ifc-lite/pull/3488) [`b777dbb`](https://github.com/LTplus-AG/ifc-lite/commit/b777dbb085d70f7f56c15c50b48e3c8e57c889a7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Flag `bim.<ns>.<method>` calls the capability catalogue never classified, instead of only flagging unknown namespaces.
  
  `inferCapabilities` (`src/inference/capability.ts`) documents a design rule of surfacing unknowns so a reviewer can investigate, but it set `observation.unknown` from the namespace alone. `INFERENCE_CATALOGUE` (`src/inference/catalogue.ts`) resolves capability per method: a namespace maps to `defaultCapabilities` plus a `methods` map where capability varies by method. A method missing from that map found its namespace known, reported `unknown: false`, and fell through to the namespace default with nothing telling the reviewer this particular call had never been looked at.
  
  `unknown` now comes from a new `isRecognisedMethod(namespace, method)`. A namespace with no `methods` map is flat — one capability covers all of it, so every method is recognised. A namespace with a `methods` map is differentiated, and membership in that map is what "classified" means, so an absent method is now reported as unrecognised. The capability itself is unchanged in every case: `lookupNamespaceMethod` still returns the namespace default, so nothing is under-granted and no grant moves. What changes is what the "Promote to tool" screen tells a human, which is why this is a `minor` rather than a `patch`: `unknown` is part of the exported `InferenceObservation`, and it flips for calls that previously came back clean.
  
  That reading of the `methods` map only holds if the map lists every real bridge method, including the ones whose answer is the namespace default — otherwise a method that exists and is granted correctly would be reported as a gap. Three namespaces were relying on the default instead, so their real methods are now written out at the capability they already resolved to: `mutate.setProperty`, `mutate.setAttribute`, `mutate.deleteProperty`, `mutate.undo` and `mutate.redo` at the namespace's deliberate `model.mutate:*` wildcard, `export.download` at `export.create:*` (it writes caller-supplied content under a caller-supplied filename, so no format target is narrower), and `viewer.select` at `viewer.read`. None of those changes an inferred capability; they record a classification that was previously implicit.
  
  Nothing machine-checks a differentiated namespace's map against `@ifc-lite/sandbox`'s `NAMESPACE_SCHEMAS`, so the two can still drift — but now in the safe direction: a bridge method added without a catalogue decision warns until someone makes one. Flat namespaces stay outside this mechanism entirely; giving one a `methods` map is what opts it in.

- [#3491](https://github.com/LTplus-AG/ifc-lite/pull/3491) [`858b75a`](https://github.com/LTplus-AG/ifc-lite/commit/858b75a0ef5636098452a2297277767efdc956a2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `bim.model.loadIfc` inferring the read-only `model.read` capability instead of `model.create`.
  
  The inference catalogue mapped every `bim.model.*` call, including `loadIfc`, to the namespace's `model.read` default. `loadIfc` loads a whole new IFC document into the app (dispatches `ifc-lite:load-file`), which is a document-creating operation, not a read — the same distinction `host/permissions.ts` already draws for `model.create` ("creation modifies the document").
  
  Because `inferCapabilities` and the runtime's per-method capability gate (`host/check.ts`) both read this same catalogue, the under-grant was not just a review-screen display issue: an extension granted only `model.read` could call `bim.model.loadIfc` and the gate would allow it, since the required and granted capability were identical (`model.read`). `bim.model.loadIfc` now requires `model.create`; `bim.model.list`/`active`/`activeId` are unaffected and still require `model.read`.

### Patch Changes

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.

## 0.5.0

### Minor Changes

- [#2957](https://github.com/LTplus-AG/ifc-lite/pull/2957) [`1118399`](https://github.com/LTplus-AG/ifc-lite/commit/11183991d9fb042221d20f1ca432dc0b2293c928) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Don't fail a flavor operation on an active-flavor pointer write that changes
  nothing, and snapshot a same-version reinstall before overwriting its bundle.
  
  Four sites wrote in two steps, and treated a refused second write as fatal
  without first asking whether that write would have stored what was stored
  already:
  
  - **`switchFlavor`** rolled every extension toggle back and reported
    `'<pointer>'` when `setActiveFlavor` was refused. Re-applying the flavor that
    is already active writes the id the pointer already holds, so the refusal
    changed nothing — and the rollback disabled every extension the target
    declares. `FlavorSwitcherCallbacks` gains an optional `readActiveFlavor()`;
    when it reports the id `activeFlavorPointer(target)` would have written, the
    switch stands. Without the callback, or when the read fails, the refusal is
    still fatal — the behaviour every host had before.
  - **`activeFlavorPointer(target)`** is now exported: it builds the id the
    pointer stores for a flavor, so the value compared is the value written by
    construction rather than a second derivation that can drift.
  - **`activeFlavorPointerAlreadyStored(read, pointer)`** is now exported and is
    the single comparison both hosts ask through, so a change to how the pointer
    is encoded lands once. It answers `false` for a pointer that is not a string,
    so an absent id can never match an unset pointer and report a refused write
    with nothing stored as a successful one.
  - **`ExtensionHostService.switchFlavor`** (viewer) wires that callback through
    `FlavorService.activeId()`, also new. It turned a failed switch into a thrown
    error, which skipped the lens, clash and sidebar restores below it.
  - **`FlavorService.resetToDefaults`** (viewer) threw when `setActiveId` was
    refused even though the baseline flavor had landed and the pointer already
    named it — the common case, since resetting is the way back from anything.
    It now rethrows only when the pointer is not provably already that id.
  
  Separately, **`installFromBytes`** (viewer) snapshotted the previous install's
  bundle bytes only when the incoming version differed. Bundle bytes are keyed by
  id and version, so a reinstall of the same version overwrote them; a loader
  rejection then deleted the record and the bundle with nothing to restore,
  wiping a working extension. The snapshot is now taken for any previous install.
  The teardown stays gated on a version change.
  
  The rollback also restores the previous record under its own guard, independent
  of the bundle bytes. The record carries the capability grants, the enabled bit,
  the install time and the source, none of which need bytes and none of which the
  user can reconstruct, so a previous install whose bytes were already gone no
  longer has its record deleted by the rollback, and a byte write that fails
  during the restore — `putBundle` is the step with a storage-quota path — no
  longer takes the record down with it. A record without its bytes is a state the
  loader names (`invalid_reference`); reinstalling the same version repairs it and
  keeps the grants, but the app offers no route to that today — the Repair queue
  passes an extension whose engine range still matches, so it never reports the
  missing bytes. Keeping the record is still the better outcome: unloaded *and*
  deleted is strictly worse than unloaded.
  
  The rollback now also checks that the record in storage is still the one this
  install wrote before undoing anything. `load` is an await point, so a user can
  uninstall while a slow load is in flight; restoring the previous record after
  that would undo an explicit uninstall. The check is on record identity, never
  on whether bytes exist, so it does not reintroduce the gate above.
  
  One cost, in the safe direction: because the snapshot is no longer gated on a
  version change, a transient failure reading the previous bundle bytes now fails
  a same-version reinstall that previously would have proceeded. Nothing is
  written or destroyed in that case; the install has to be retried.
  
  Each comparison is one-directional: `false` means "not provably a no-op", never
  a guess, so anything unreadable costs only a refusal that was already the old
  behaviour. No path reports success while the stored state differs from what a
  successful operation would have left.

- [#3026](https://github.com/LTplus-AG/ifc-lite/pull/3026) [`b59c520`](https://github.com/LTplus-AG/ifc-lite/commit/b59c5206a154728139d1307bf823e5c5d7c4786a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `revalidateAgainstSdk` silently treating an unverifiable extension as fine after an SDK bump.
  
  An extension whose declared `engines.ifcLiteSdk` range is too loose to evaluate (e.g. a wildcard like `2.x`) gets `compatibility.status: 'permissive'` — the range comparator's own docs describe this as "worth a re-test, even if the range technically passes." When such an extension has no declared tests (or its bundle bytes aren't available), the test run comes back `outcome: 'skipped'` — nothing actually confirmed it still works. `needsRepair` only included skipped rows whose status was `'outdated'`, so a permissive, self-unverifiable extension never surfaced in the repair queue after a major SDK bump. Since `'skipped'` can only occur for `'outdated'` or `'permissive'` rows (the `'compatible'` branch always resolves to `'pass'` without touching the test runner), `needsRepair` now includes every skipped row.
  
  The rule now lives in one exported function, `needsSdkRepair`. The viewer's repair panel carried a second copy of the predicate to decide which rows get a Repair button, so widening only the queue side made the header ("N need fixing") count permissive, skipped extensions whose rows offered no way to fix them. Both sides call the shared function, and a rendering test pins the invariant the two copies were supposed to preserve: the header count equals the number of rows with a Repair button.

### Patch Changes

- [#3027](https://github.com/LTplus-AG/ifc-lite/pull/3027) [`447f02e`](https://github.com/LTplus-AG/ifc-lite/commit/447f02eefc2933c63c03aea6c7793343df20fcd7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Bound the AST walks over extension-author source so a deeply nested script is
  reported, not fatal.
  
  `validateCode` and `inferCapabilities` both fed an AST parsed from
  author-supplied source to `acorn-walk`'s `walk.simple`, which recurses once per
  AST level. A script nested a few hundred levels deep threw
  `RangeError: Maximum call stack size exceeded` out of the middle of both
  functions, escaping the result shape each one is declared to return. Measured
  here, an 800-level script overflowed and a 700-level one did not, and which of
  the two overflowed moved with test ordering — the failure point tracked whatever
  stack the caller happened to have left.
  
  Both now traverse through a new internal `walkBounded`
  (`src/ast/bounded-walk.ts`), which keeps its own stack on the heap and stops at
  `MAX_AST_DEPTH = 1000` (~500 source levels of `if (1) { … }`; acorn's own parser
  gives up somewhere above that, but where depends on the host's remaining stack —
  measured on Node 22 between 1100 and 4000 source levels, so it is not a fixed
  floor to sit under). It descends using `acorn-walk`'s `base` visitor
  and reports nodes in `walk.simple`'s post-order, so which child positions count
  as nodes — non-computed member properties and object keys stay unvisited — and
  the order they arrive in are unchanged. Behaviour below the bound is identical.
  
  Catching the `RangeError` would have been the smaller change and is the wrong
  one: it makes the accept/reject boundary depend on the remaining call stack, so
  the same script passes on one code path and fails on another. The bound is a
  reported result instead.
  
  What each site returns at the bound:
  
  - **`validateCode`** adds an `invalid_value` error naming the limit and returns
    `ok: false`. A truncated walk has not proven the source clean; anything below
    the cut-off went uninspected, so reporting `ok` would be a pass on a partial
    inspection.
  - **`inferCapabilities`** returns an empty capability set *and* a `parseErrors`
    entry naming the limit. The capabilities found before the walk stopped are a
    floor, not the answer. Returning them alone would fail open in both callers:
    `migrateSavedScripts` treats an empty set as "grant `model.read` and migrate
    anyway", and the promote dialog renders it as "no `bim.*` calls detected".
    `parseErrors` is the channel both already use to refuse a script — the
    migration now skips it and the dialog shows its warning.
  
  No public API change; `walkBounded` is not exported from the package entry
  point.

- [#3070](https://github.com/LTplus-AG/ifc-lite/pull/3070) [`f1ee3e8`](https://github.com/LTplus-AG/ifc-lite/commit/f1ee3e88889281af34f0e382cef7ea57ee9d47c1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Put the entry-script scan on the package's one AST walker, and fail closed on a
  subtree the walker cannot descend.
  
  Three follow-ups to the bounded-walk work, all latent rather than live — no
  input reaching this package today takes any of the paths below.
  
  **One walker, one bound.** `src/ast/bounded-walk.ts` opened with "this module is
  the single traversal used by every AST consumer here… Callers vary the visitor;
  they do not re-implement the traversal", while `host/source-wrap.ts` ran its own
  hand-written traversal with its own private `MAX_AST_DEPTH = 1000` and its own
  generic child enumeration. Two walkers and two constants with a comment telling
  the next reader the second one did not exist. `checkBannedConstructs` now calls
  `walkBounded`; the duplicate constant and the generic `childNodes` helper are
  gone.
  
  The migration narrows which child positions get *reported* — `acorn-walk`'s
  `base` skips non-computed member properties, plain object keys, labels,
  `ExportSpecifier`s and pattern `Property` wrappers, which the generic
  property-crawl reported as nodes. It does not narrow what the scan *catches*: a
  differential run over 59 sources placing each banned construct in an exotic
  position found no banned node reached by the generic crawl and missed by
  `base`, including the pattern-default case where the `Property` wrapper is
  skipped but the `ImportExpression` under it is still visited via `ObjectPattern`.
  The accept/reject depths are unchanged for both shapes measured (`if`-nesting
  and arrow chains), and a test now pins `wrapEntrySource` and `validateCode`
  against each other across the boundary so a future divergence fails.
  
  **A missing `base` is now a failure, not a silent stop.** `walkBounded` reported
  a node it had no `base` for and skipped its entire subtree. Every caller is a
  scanner looking for things it must not find, so a skipped subtree was a scan
  that failed open: `validateCode` returned `ok`, `inferCapabilities` published an
  under-counted capability set, and `wrapEntrySource` wrapped the script — none of
  them could tell "found nothing" from "never looked". `acorn-walk` throws on a
  missing `base` for exactly this reason; we report instead of throwing because
  these callers are declared to return a result. The result now carries
  `unwalkableTypes`, and all three callers treat a non-empty list the way they
  already treat `depthExceeded`. This becomes reachable the first time acorn is
  upgraded ahead of `acorn-walk` — the skew that landed class static blocks,
  import attributes and `await using`. Verified against acorn 8.18.0 /
  acorn-walk 8.3.5: no node type the walk actually reaches is missing a base.
  (`ExportSpecifier` has no `base` entry, but `base.ExportNamedDeclaration` never
  descends into `specifiers`, so the walk never dispatches on it — it is unreached,
  not unwalkable.) The tests reproduce the skew by removing one `base` entry rather
  than waiting for an upgrade.
  
  **Two comments that named a number acorn does not have.** The walker's docstring
  claimed acorn "gives up at roughly 1200 source levels" and `source-wrap.ts`
  claimed "roughly twice this depth". Both understate — so they erred safe — but
  as written they were the numbers a future reader would cite to justify raising
  the bound. Measured on Node 22, the same script parses at 1100 source levels and
  aborts the process at 1200 in a default-stack run (a fatal V8 abort, exit 134,
  not a catchable error), is rejected at 1200 under this repo's vitest workers,
  and parses at 4000 under `node --stack-size=4000`. The parser's give-up point is
  a property of the host's remaining stack, not of acorn, and the docstring now
  says so — which is the argument for a fixed heap-based bound, not against it.
  
  `MAX_AST_DEPTH` is unchanged at 1000. No public API change; `walkBounded` is
  still not exported from the package entry point.

- [#3025](https://github.com/LTplus-AG/ifc-lite/pull/3025) [`870ec9e`](https://github.com/LTplus-AG/ifc-lite/commit/870ec9ee9a35f798196c59ce82e65e210eddd429) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Make `wrapEntrySource`'s banned-construct check walk the entire entry-script AST instead of only its top-level statements.
  
  The check existed to flag `import`/`export` syntax at wrap time so extension authors get a clear, early error instead of a confusing runtime failure. It only ever inspected `ast.body`, so any of those constructs written inside a nested function, arrow body, or class method passed silently. In practice the QuickJS sandbox realm has no module loader registered, so a nested dynamic `import(...)` was always going to fail at runtime anyway with an opaque engine error — this change moves that failure earlier and makes it legible, and closes the gap between what the check's name and callers assume ("banned constructs are caught") and what it verified.
  
  The walk now also flags dynamic `import(...)` anywhere it appears, not just static top-level `import`/`export` declarations (which the ECMAScript grammar restricts to the top level regardless of where the walk looks). `eval` and `new Function` are deliberately left alone: both run confined inside the same non-module sandbox realm with no path to the host bridge, and banning them would restrict legitimate extension code for no isolation benefit.
  
  The walk iterates over an explicit stack rather than recursing, and stops at a fixed depth of 1000 AST levels. `wrapEntrySource` returns a `ValidationResult`, so a deeply nested entry script has to come back as a reported error; a recursive walk instead threw a `RangeError` ("Maximum call stack size exceeded") out of the middle of it, at roughly 500 nested blocks. Past the bound the script is now rejected with an `invalid_value` error naming the limit, matching how acorn's own parser already degrades on input it cannot handle. Real entry scripts nest a few tens of levels deep.

## 0.4.2

### Patch Changes

- [#2610](https://github.com/LTplus-AG/ifc-lite/pull/2610) [`bd92912`](https://github.com/LTplus-AG/ifc-lite/commit/bd92912965b6b1ab6573a4b304b1e54d494c22b7) Thanks [@louistrue](https://github.com/louistrue)! - Internal tidy-up only, no behaviour change: the sandbox's `try { value = fn(...) } catch (err) { throw err }` is now a plain call, which is what rethrowing an unchanged error already did.

  This ships because the repo's new lint gate flagged it (`no-useless-catch`), not because anything was wrong at runtime.

## 0.4.1

### Patch Changes

- [#2083](https://github.com/LTplus-AG/ifc-lite/pull/2083) [`6cbf69a`](https://github.com/LTplus-AG/ifc-lite/commit/6cbf69acb2163ab671c41df36878f4d4e490e244) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop `IfcServerClient.parseStream()` reporting a truncated stream as a successful parse, and log four failures that were previously invisible.

  **Behaviour change (`@ifc-lite/server-client`):** `parseStream()` now throws `Stream ended without a complete event` when the SSE stream finishes without a `complete` or `error` event. Previously, a connection that dropped mid-parse — or a final frame truncated mid-JSON, whose `JSON.parse` failure was swallowed by a bare `catch {}` — ended the async generator normally, so `for await (const event of client.parseStream(file))` simply exited and the caller saw a successful parse that had produced only part of the model. The sibling `parseStreamToParquet()` already enforced this contract (`Stream ended without complete event`); the two paths now agree. Consumers that `break` out of the loop early are unaffected: an early return does not run the check.

  Two further `parseStream()` fixes: a malformed SSE frame is now reported via `console.warn` instead of being dropped silently, and `yield` has been moved out of the `try` that wraps `JSON.parse`, so an error thrown into the generator by the consumer propagates instead of being swallowed as if it were a bad frame.

  New warnings elsewhere, no behaviour change:

  - `@ifc-lite/extensions` — an `AuditLog` subscriber that throws now warns once per listener (latched, so a persistently broken subscriber cannot log once per audited action). Delivery to the other listeners is unchanged.
  - `@ifc-lite/collab-server` — the layer-registry auto-merge path warns when it skips because the pushed layer cannot be read, when a ref layer cannot be read during the idempotency probe, and when a merge attempt throws. Auto-merge failures are still contained and still never fail the push that triggered them; they are just no longer invisible to the operator.
  - `@ifc-lite/sdk` — `bsdd` warns when the paginated `classProperties` fallback fails. The partial result is still returned, but it is also cached, so one transient failure otherwise answered every later call for that URI until the entry expired.

## 0.4.0

### Minor Changes

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Layer PRs foundation (docs/architecture/layer-prs):

  - **ifcx**: deletion-overlay tombstones (`ifclite::deleted`) with shadow/resurrect semantics and child-path shadowing in both composition engines; `bakeLayers` tombstone-free materialization; canonical serialization with blake3 content addressing (`computeLayerId`, `computeStackHash`); provenance manifest v1 (`createProvenanceManifest`, `getProvenance`/`setProvenance`, `validateProvenance`).
  - **diff**: opt-in per-componentKey sub-hash mode (`buildComponentFingerprints`) and `changedComponents` on diff entries; the whole-blob `dataHash` default is unchanged.
  - **extensions**: scope-claim grammar — capability expressions extended with entity selectors (`model.mutate:Pset_FireSafety*@IfcWall&storey=EG`), with grant-coverage and op-level enforcement matching.
  - **mutations**: `changeSetToOps` expressId→GlobalId bridge with blake3 content-derived identity fallback recorded for the manifest `identity_map`.
  - **collab**: `extractMinimalLayer` now expresses deletions (entity tombstones plus `null` removals), closing the documented additive-only deferral; new `publishLayer` freezes a draft into an immutable, content-addressed, provenance-stamped layer.
  - **merge** (new package): three-way merge engine over (entity, componentKey) states with explicit conflict records, resolution application, merge-layer emission with `manifest.merge`, revert (inverse-op layers), and rebase.

## 0.3.5

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

## 0.3.4

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

## 0.3.3

### Patch Changes

- [#1487](https://github.com/LTplus-AG/ifc-lite/pull/1487) [`54b5c6b`](https://github.com/LTplus-AG/ifc-lite/commit/54b5c6b043ebd83dc9b10bd15e9973e6a58293cb) Thanks [@louistrue](https://github.com/louistrue)! - Pin the gzip MTIME header to 0 in `packBundle` so `.iflx` bytes are deterministic for the same input. Previously the header embedded wall-clock seconds, so re-packing identical content in a different second produced a different content-addressed bundle hash (and flaked the determinism test). Matches the fix already shipped in the flavor packer.

## 0.3.2

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.

## 0.3.1

### Patch Changes

- [#946](https://github.com/LTplus-AG/ifc-lite/pull/946) [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0) Thanks [@louistrue](https://github.com/louistrue)! - Fix a batch of verified findings from a full-codebase review (security, correctness,
  data-loss, and resource/memory leaks). Highlights:

  **Security**

  - collab-server: a malformed WebSocket frame no longer crashes the whole process
    (decode is wrapped; a bad frame is rejected/audited instead of throwing).
  - mcp: the local HTTP transport now validates `Host`/`Origin` and no longer sends a
    wildcard `Access-Control-Allow-Origin`, closing a DNS-rebinding/CSRF hole; the
    `AuthScope.modelIds` allowlist is now enforced at model resolution.
  - server-bin: `extractZip` uses `execFileSync` (argv, no shell), removing command
    injection via archive/destination paths.
  - export / sdk / cli / mcp / lists / viewer CSV exporters now neutralize spreadsheet
    formula injection (CWE-1236) consistently.
  - create-ifc-lite: validates the project name (no path traversal) and drops the
    unused `execSync`-based downloader.
  - embed-sdk: inbound `postMessage` now validates `event.origin`.

  **Correctness / data-loss**

  - parser: `lengthUnitScale` survives the worker transport; the nested STEP list
    parser is string-aware (commas/parens inside quoted values no longer mis-split).
  - mutations: deleting a property from a session-created pset and replaying
    `UPDATE_ATTRIBUTE` / `CREATE_PROPERTY_SET` mutations now work.
  - export: merged-export ID remapping no longer rewrites `#N` inside quoted strings.
  - drawing-2d: GPU section cutter triangle upload/readback use correct WGSL std-layout
    offsets and strides.
  - ifcx: cyclic children no longer abort the parse; spatial children round-trip; the
    mesh transform guards a zero/non-finite homogeneous `w`.
  - data / cache: a `NULL` string property value stays `null` instead of becoming `""`.
  - pointcloud, bcf, server-client, query, viewer-core, viewer store/federation: assorted
    decoding, federation-id, and selection-state fixes.

  **Resource / memory leaks**

  - geometry, query (DuckDB), renderer (GPU buffers), collab (federation presence),
    sandbox (host log capture + runtime), mcp (clash mesh cache), server-bin (signal
    listeners), and the viewer renderer on unmount now release resources deterministically.

  **Hardening (apps, not published)**

  - server: a dedicated `server-release` Cargo profile (`panic = "unwind"`) plus a
    `CatchPanicLayer` contain a malformed-IFC parse panic to the offending request
    instead of aborting the whole server.
  - desktop (Tauri): a Content-Security-Policy is set, and unused `shell:*` /
    `fs:allow-write|mkdir|remove` capabilities (and the unused shell plugin) are removed.

  **Second pass** (additional verified findings)

  - collab-server: S3 log load now follows `ListObjectsV2` pagination (no dropped frames);
    awareness frames are size-capped + rate-limited; path-lock verify runs after role/rate-limit;
    the blob route requires auth and `/metrics` can be token-gated.
  - server-bin: downloaded binaries are SHA-256 verified against a release sidecar (fail-closed on
    mismatch, warn-if-absent for older releases).
  - extensions: inner-ring capability check fails _closed_ for unknown namespaces; signing
    canonicalization is now injective (length-prefixed).
  - correctness/leaks: mutations quantity type+unit preserved on replay; `findByProperty` boolean
    comparisons; Parquet REAL columns kept as Float64; blob GC fail-safe on missing `uploadedAt`;
    spatial-hierarchy + codegen cycle guards; BVH NaN edge; bSDD/playground caches bounded;
    point-cloud GPU asset freed on federation error; mcp `parseColor` rejects non-hex; bcf/SVG/STEP
    output escaping; and more.

## 0.3.0

### Minor Changes

- [#874](https://github.com/LTplus-AG/ifc-lite/pull/874) [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85) Thanks [@louistrue](https://github.com/louistrue)! - Remove unused public exports that had zero consumers anywhere in the monorepo (coordinated breaking change). Each was verified against internal code, the other apps, the examples, the scaffolding templates, and the docs before removal.

  - **@ifc-lite/geometry**: drop `LODGenerator` / `LODConfig` / `LODMesh` (`lod.ts`), `DEFAULT_MATERIALS` / `getDefaultColor` / `getDefaultMaterialColor` / `MaterialColor` (`default-materials.ts`), and `calculateDynamicBatchSize`.
  - **@ifc-lite/parser**: drop `StyleExtractor` (and its `IFCMaterial` / `StyleMapping` types) and `OpfsSourceBuffer`.
  - **@ifc-lite/data**: drop `isBuildingLikeSpatialTypeName` — the enum-based `isBuildingLikeSpatialType` and the other spatial-type predicates stay.
  - **@ifc-lite/extensions**: drop `slugify` and `suggestedExtensionId`; the sibling id helpers (`suggestedCommandId`, `flavorImportedId`, `flavorMergedId`, `DEFAULT_FLAVOR_ID`) are retained.
  - **@ifc-lite/wasm**: drop the debug-only `debugProcessEntity953` / `debugProcessFirstWall` methods and the never-wired `scanEntityIndexShard` (Path C sharded-scan) export.

  Also removes the dead `ifc-lite-engine` crate (no workspace dependents) and the no-op `serde` feature on `ifc-lite-core` (it gated no code).

## 0.2.0

### Minor Changes

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Phase 2 authoring pipeline — parsing, repair loop, diagnostics.

  Closes 5 more plan tasks (P2.T8, T9, T10, T16, T17). The chat-side
  authoring loop now has every library piece it needs to drive the LLM
  through plan → bundle → validate → repair → install.

  - **`authoring/synthesize.ts`** (T8/T9/T10) — `parseBundleOutput`
    extracts fenced `ifc-extension-manifest` / `ifc-extension-code` /
    `ifc-extension-widget` blocks from a chat response into a
    structured bundle. Manifest + widget JSON parsed; code stays as
    text. Surfaces structured errors on missing path attributes,
    duplicate manifest blocks, code-without-manifest. Bug found during
    development: the original regex used `\s+` for the attribute
    separator which greedily ate the JSON via `\n` matching as
    whitespace — fixed to `[ \t]+`, reproducer in tests.

  - **`authoring/repair.ts`** (T16) — `runRepairLoop` drives the
    authoring loop: calls the LLM `AuthoringStep`, validates the
    response (manifest + widgets + code + cross-references +
    capabilities), feeds structured diagnostics back as a user turn,
    retries up to `maxAttempts` within `totalBudgetMs`. Per-attempt
    wall-clock budget enforced via promise race. Defensive copies of
    the conversation passed to the step so callers can't mutate the
    internal buffer.

  - **`authoring/repair.ts:validateBundleResponse`** — single-pass
    validation: manifest → widgets → code → cross-reference. Used by
    both the repair loop and by callers that just want to validate an
    output without retrying.

  - **`authoring/diagnostics.ts`** (T17) — `groupDiagnostics` /
    `renderDiagnostics` / `summariseDiagnostics`. Groups errors by
    leading scope (handles both JSON paths and file paths
    correctly), renders markdown-ish blocks for the chat UI, produces
    short summaries for toasts / headers.

  Tests: 504 (up from 482 / +22). New test files: `synthesize.test.ts`,
  `repair.test.ts`, `diagnostics.test.ts`. Two real bugs caught by
  tests during development — the fence-regex greedy-eat and the
  diagnostic scope leading-segment split.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Flavor `.iflv` packing + prompt overlay helpers + plan-stub generator.

  Closes 4 more plan tasks on the library side. All host-agnostic, fully
  tested headlessly.

  - **`flavor/packer.ts`** (P3.T7, P3.T9) — `packFlavor(flavor, opts)`
    produces a gzipped JSON `.iflv` envelope embedding the flavor plus
    optionally each extension's `.iflx` bytes. `unpackFlavor(bytes)`
    validates the envelope, runs the flavor through `validateFlavor`,
    and surfaces decoded extension bundles. Same deterministic-output
    guarantee as `.iflx`. Strict base64 decode hardens against silently
    corrupted payloads.
  - **`flavor/overlay.ts`** (P4.T11) — `clampOverlay(content)` trims +
    applies the 4000-token soft cap (configurable) before persisting the
    personal prompt overlay; `overlayParagraphDiff(prev, next)` lets the
    memory-extractor UI highlight added vs. removed paragraphs.
  - **`miner/plan-stub.ts`** (P4.T7) — `planFromPattern(pattern)`
    translates a mined `MinedPattern` into an `AuthoringPlan` skeleton:
    one command + one toolbar contribution; capabilities unioned from a
    conservative per-intent map; one fixture-bound smoke test; notes
    field attributes the pattern occurrence count and last-seen time.

  Side fix: `signing/base64.ts:fromBase64` is now strict (length % 4,
  regex-validated alphabet). Was lenient before; corrupted payloads
  would silently decode to garbage on Node. Matches the bundle/iflx
  hardening from the PR-review pass.

  Tests: 445 (+24 across 3 new test files). All source files under 400
  lines.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Phase 1 UI finish + Phase 2 authoring kernel + Phase 4 integration.

  Closes 14 plan tasks across three phases. Big-impact session — the
  extensions system is now reachable end-to-end on the web: chat →
  script → promote → review → install → command-palette → toolbar →
  audit-log.

  **Phase 1 — UI finish:**

  - **P1.T8 command palette merge** — `CommandPalette.tsx` now reads
    `commandPalette` slot contributions, surfaces them under a new
    "Extensions" category, and dispatches via the new `runCommand`
    host method.
  - **P1.T9 toolbar slot** — `ExtensionToolbarSlot.tsx` renders
    `toolbar.right` contributions with `when`-clause visibility
    evaluation against a viewer-state context; mounted in `MainToolbar`.
  - **P1.T11/T12 promote-to-tool** — `PromoteToolDialog.tsx` button in
    `ScriptPanel.tsx` (Sparkles icon next to Save). Reads the editor
    source, infers a minimal capability set via `inferCapabilities`,
    synthesises a single-command bundle (manifest + handler wrapper),
    routes through `CapabilityReview` for the security gate, installs.
  - **P1.T17 audit log UI** — `AuditLogPanel.tsx` with kind filter
    chips, per-event tones, JSON export, clear. Toggled inside the
    Extensions panel header.

  **Phase 2 — AI authoring kernel:**

  - **P2.T1 intent classifier** — `authoring/classify.ts`. Rule-based
    routing: one-shot / authoring / fork / out-of-scope. Refusal
    matchers for path-traversal, shell-exec, npm-install, and
    exfiltration phrasing.
  - **P2.T3 plan card** — `PlanCard.tsx` renders an `AuthoringPlan`
    with editable summary, contribution removal, capability opt-out,
    risk-tier badges, and test summary. Approve/cancel route to host.
  - **P2.T6 authoring contract prompt** — `authoring/prompt.ts`.
    `buildAuthoringContract()` returns the static, cacheable prompt
    fragment: manifest schema, widget DSL table, capability catalogue
    with risk tiers, style rules, test convention, failure modes.
    Deterministic for cache-hit reliability.
  - **P2.T20/T21/T22 widget renderer** — `widget/WidgetRenderer.tsx`
    walks the 15 DSL node types into matching React components. Data
    bindings resolve via JSONPath-ish `"$.foo.bar"`. Buttons dispatch
    through a `WidgetRendererContext.invokeCommand` callback so
    widgets stay command-id-driven (no closures, no inline scripts).

  **Phase 3 — saved-scripts migration:**

  - **P3.T15** — `flavor/migrate-scripts.ts`. `migrateSavedScripts(scripts)`
    produces a starter flavor + per-script synthetic extension bundles.
    Capability inference per script; conservative fallback to
    `model.read`. Tests cover slug stability, namespace override,
    parse-failure skip.

  **Phase 4 — self-improvement integration:**

  - **P4.T6 filter against installed** — `miner/filter.ts`.
    `filterAgainstInstalled` drops mined patterns the user already has
    an extension covering, based on a capability → intent reverse map.
  - **P4.T8 idle scheduler** — `miner/scheduler.ts`. `IdleMineScheduler`
    re-arms a debounced timer on every action-log push, fires the
    miner on idle, respects a min-interval floor, dispatches scored
    patterns to subscribers.
  - **P4.T12 system prompt overlay** — `system-prompt.ts` (viewer)
    appends the active flavor's prompt overlay inside a dedicated
    cacheable trailing section.

  **Viewer host service:**

  - `ExtensionHostService.runCommand(id)` — looks up the owning
    extension, activates it (idempotent), loads the entry handler
    source, wraps with `wrapEntrySource`, runs in the sandbox.

  Tests: 482 (up from 445 / +37). All source files under the 400-line
  cap. No new test files for UI components (Vercel preview verifies);
  new test files: `authoring/classify.test.ts`, `authoring/prompt.test.ts`,
  `flavor/migrate-scripts.test.ts`, `miner/scheduler.test.ts`,
  `miner/filter.test.ts`.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Introduce `@ifc-lite/extensions` package and the `ifc-lite ext` CLI
  subcommand — the Phase 0 foundation of the user-customization /
  AI-authored-extensions system designed in
  `docs/architecture/ai-customization/`.

  The package exposes:

  - **Manifest validator** — hand-rolled, dependency-free; produces
    structured `{ path, code, hint }` errors for use by the future
    AI repair loop.
  - **Capability grammar** — parser, matcher, OCAP catalogue, risk
    classifier, and set-diff for re-consent flows.
  - **`when` clause language** — parser + evaluator for the slot
    visibility expressions used by host UI.
  - **`SlotRegistry`** — in-memory pub/sub for contribution points;
    the substrate for Phase 1's host UI bindings.
  - **Bundle loader and `.iflx` pack/unpack** — directory and gzipped
    JSON envelope variants, deterministic round-trip.

  The CLI adds `ifc-lite ext validate <path>` (returns structured JSON
  with `--json`) and `ifc-lite ext init <dir>` (scaffolds a minimal
  valid bundle).

  No host integration yet. UI loader, runtime activation, sandbox
  wiring, audit log, AI authoring, flavors, and self-improvement loops
  arrive in subsequent phases.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Phase 1 — end-to-end `entry.activate(ctx)` execution.

  The activation runtime now actually runs extension entry scripts. The
  calling convention for v1 is settled:

  - Entry files are **plain JavaScript** that define a top-level function
    matching the entry name (`activate`, `deactivate`, or a command
    handler id).
  - The function takes a `ctx` parameter; for v1, `ctx = { bim }` only.
    Future ctx fields (`fetch`, `storage`, `notify`, `onDispose`, `t`,
    `meta`) hang off the same contract — no rewrite required.
  - ES module syntax (`import`, `export`) is **not supported** in v1.
    The source-wrap parser rejects it with structured errors; the CLI
    scaffold writes the right shape.
  - Async user code is fire-and-forget at activation: the IIFE may
    return a Promise (`activateResult.value`), but the runtime does not
    await it. Long-running work belongs on command/trigger fires.

  Three new modules:

  - **`host/source-wrap.ts`** — wraps user source as an IIFE that
    installs `__ifclite_ctx__` and `bim`, then invokes the entry
    function. Validates with acorn; rejects `import`/`export`
    statements before the sandbox ever sees the code.
  - **`host/memory-factory.ts`** — `createMemorySandboxFactory()`. Host
    realm `new Function()`-backed factory for headless tests. **Not a
    security boundary** — documented in-file. Production hosts use the
    QuickJS factory that ships with the viewer.
  - **`host/runtime.ts`** (extended) — `ExtensionRuntime.activate(id, grants, bundle)`
    reads the entry script from the bundle, wraps it, runs it, captures
    logs + duration + return value. Disposes the sandbox on any
    failure. `deactivateWithBundle` mirrors the flow for the optional
    `entry.deactivate` script.

  Test count: 307 (up from 269 / +38). The activation flow tests use
  the in-memory factory to exercise the full pipeline end-to-end —
  bundle in, IIFE out, activateResult captured. The viewer-side QuickJS
  factory adapts `Sandbox.eval` to the same `RuntimeSandboxHandle.run`
  shape; that wiring lands with the UI integration.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Phase 1 — extension activation runtime (security layer).

  Three new host-side modules:

  - **`host/permissions.ts`** — `capabilitiesToPermissions(grants)`
    derives the existing `@ifc-lite/sandbox` permission flags from a
    fine-grained capability set. This is the **outer ring**: a
    whole-namespace gate the sandbox enforces.
  - **`host/runtime.ts`** — `ExtensionRuntime` manages a sandbox per
    active extension. Uses a pluggable `RuntimeSandboxFactory` so the
    viewer can wire `@ifc-lite/sandbox` in while tests / CLI use stubs.
    Idempotent activate / deactivate / disposeAll.
  - **`host/check.ts`** — `checkMethodCall` / `assertMethodCall` /
    `CapabilityDeniedError`. The **inner ring**: per-`bim.<ns>.<method>`
    capability check used by the future bridge wrapper. Defence in depth
    — even if the sandbox flag would allow the call, the method-level
    check refuses it without an explicit capability grant.

  The runtime does **not** yet invoke `entry.activate(ctx)` — that
  requires settling a cross-realm `ctx` calling convention for QuickJS
  (the existing sandbox uses globals, not parameter passing). That
  design lands with the viewer-side UI wiring. The runtime exposes the
  sandbox handle so the host can drive script evaluation when ready.

  Test count: 269 (up from 231 / +38). Coverage includes every
  capability scope's permission derivation, the activation lifecycle,
  idempotence, factory error propagation, and the inner-ring method
  check for both pass and deny paths.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Phase 1 Stage A — host-agnostic library layer for the extension system.

  New modules:

  - **Storage** (`/storage`) — `ExtensionStorage` interface,
    `InstalledExtensionRecord` type, `InMemoryExtensionStorage`
    implementation for tests/CLI, SHA-256 bundle hashing via WebCrypto.
  - **Host** (`/host`) — `ExtensionLoader` (composes storage + manifest
    validation + slot registry + activation dispatcher), and
    `ActivationDispatcher` (event-driven at-most-once activation per
    session, with sequential async listener semantics).
  - **Audit** (`/audit`) — append-only ring buffer with byte + count
    caps, JSON export, filter API for the future security review UI.
  - **Inference** (`/inference`) — acorn-based AST walker that turns a
    saved script into a minimum capability set for the "Promote to tool"
    UX. Conservative: ambiguous calls over-grant rather than under-grant.

  Dependencies added: `acorn` and `acorn-walk` (tiny, standard ES parser
  used by ESLint/Webpack/Babel; chosen over zero-dep regex to avoid
  under-granting on edge cases).

  UI integration (viewer-side React provider, Promote-to-Tool dialog,
  capability review screen, Settings → Extensions page) and the
  sandbox capability bridge are intentionally not in this changeset.
  They land in the next batch where browser interactivity is verifiable.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Viewer UI integration for the extension system (Phase 1 UI batch).

  Web-reachable surface: the Settings page is desktop-only, so the
  extension surface is now a togglable right-dock panel reachable from
  the Command Palette ("Extensions"). It mirrors how IDS / BCF / Lens
  panels are surfaced.

  New viewer modules (`apps/viewer/src/`):

  - `services/extensions/idb-storage.ts` — IndexedDB-backed
    `ExtensionStorage` implementing the package interface. Two object
    stores keyed by `id` and `<id>@<version>`. Recovery rebuild on
    schema mismatch (mirrors `services/ifc-cache.ts`).
  - `services/extensions/sandbox-factory.ts` — adapts
    `@ifc-lite/sandbox.createSandbox` to the package's
    `RuntimeSandboxFactory`. Maps `run` to `Sandbox.eval`, threads
    `setGlobal` through prepended assignments, marshals log entries.
  - `services/extensions/host.ts` — `ExtensionHostService` singleton:
    composes storage + slot registry + activation dispatcher + extension
    runtime + audit log behind one facade. Exposes `init`,
    `previewBundle`, `installFromBytes`, `uninstall`, `setEnabled`,
    `listInstalled`, slot subscriptions, change signal.
  - `sdk/ExtensionHostProvider.tsx` — React context built on top of
    `BimProvider`; service identity is stable across renders.
  - `hooks/useSlotContributions.ts`, `hooks/useInstalledExtensions.ts` —
    thin reactive hooks.
  - `components/extensions/ExtensionsPanel.tsx` — dock panel: install
    via drag-drop / file picker, list with enable/disable/uninstall.
  - `components/extensions/CapabilityReview.tsx` — modal with per-row
    risk badges (green/yellow/red), opt-out per capability, typed
    "approve" confirmation for red-tier grants.
  - `store/slices/extensionsSlice.ts` — `extensionsPanelVisible` toggle
    state.

  Wired into existing surfaces:

  - `App.tsx`: `<ExtensionHostProvider>` wraps the routed content
    inside `<BimProvider>`.
  - `ViewerLayout.tsx`: renders `ExtensionsPanel` on both desktop and
    mobile branches when visibility flag is set.
  - `CommandPalette.tsx`: new "Extensions" entry under the Panels
    category that exclusively activates the dock panel and uncollapses
    the right panel.

  Package-side change: `@ifc-lite/extensions/audit/log.ts` —
  `AuditLog.append`'s input type now uses `DistributiveOmit` so per-kind
  fields (`reason` on `unhealthy`, `previousVersion` on `update`) stay
  visible to TypeScript without call-site casts.

  Tests still 307 (no new test additions this turn; viewer-side React
  Testing Library coverage lands with the user's browser verification
  pass). No regressions in any of the 22 existing test files.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Library-layer ground for Phase 2 / Phase 3 / Phase 4.

  This batch fills in the host-agnostic data layers across three phases.
  No viewer/CLI integration in this changeset — the UI surfaces hook into
  these in subsequent work.

  **Phase 3 — Flavors (`/flavor`):**

  - `types.ts` — `Flavor`, `FlavorExtension`, `SavedLens`, `SavedQuery`,
    `KeybindingOverride`, `LayoutOverride`, `PromptOverlay`,
    `FlavorAuthor`, `FlavorSnapshot`.
  - `schema.ts` — hand-rolled `validateFlavor` mirroring the manifest
    validator pattern.
  - `diff.ts` — structured `diffFlavors(theirs, ours)` producing
    per-section diffs (extensions / lenses / saved queries /
    keybindings / settings / prompt overlay).
  - `merge.ts` — three-way `mergeFlavors(base, theirs, ours)` with
    conflict surfacing. Extensions union by id with higher-semver
    version + capability intersection; settings per-key with
    base-aware resolution; prompt overlay appended with separator.
  - `storage.ts` — `FlavorStorage` interface + `InMemoryFlavorStorage`
    with auto-snapshot on every write (cap configurable) and
    active-flavor pointer.

  **Phase 4 — Action log + miner (`/log`, `/miner`):**

  - `log/types.ts` — `ActionEvent` discriminated union over
    ~18 intent kinds (model.load, lens.apply, export.run, ...) with
    intent-specific `params` schemas. Privacy by construction —
    params hold metadata, never content.
  - `log/writer.ts` — `ActionLog` append-only buffer with UTF-8
    byte cap, count cap, deep-frozen records, subscribe API for
    reactive observers, JSON export.
  - `miner/sequence.ts` — `mineSequences` finds frequent n-gram
    intent patterns per session, filtered by occurrence + distinct-
    session thresholds. `splitSessions` separates events by
    configurable gap.
  - `miner/score.ts` — `scorePattern` combines frequency × recency
    × session diversity with exponential decay; `topPatterns` ranks
    for the suggestion UI.

  **Phase 2 — library bits (`/authoring`, `/widget`, `/validate`):**

  - `authoring/plan.ts` — `AuthoringPlan` schema + `validatePlan`.
    Holds `summary`, `rationale`, `contributions`, `capabilities`,
    `triggers`, `widgets`, `tests` for the plan-before-code UX.
  - `widget/schema.ts` — declarative widget DSL: 15 node types
    (Stack, Group, Text, Field, Button, Table, Chart, Markdown,
    Tabs, Separator, EmptyState, Spinner, ErrorBanner, EntityList,
    Tree, KeyValueGrid). `validateWidget` walks the tree.
  - `validate/code.ts` — acorn-based AST walker rejecting banned
    globals (`globalThis`, `window`, `process`, `document`, `self`),
    banned calls (`eval`, `Function`), and dynamic `import()` with
    non-literal specifiers or unauthorised paths.
  - `validate/cross-ref.ts` — `crossReferenceBundle` confirms entry
    paths, widget paths, lens / exporter / IDS validator handlers
    resolve; optionally validates test fixture ids against a
    catalogue.

  Top-level barrel exports each new module group via `export *`.

  Plan completions (13 tasks): P2.T2, P2.T11, P2.T12, P2.T19;
  P3.T1, P3.T2, P3.T3, P3.T10, P3.T12; P4.T1, P4.T2, P4.T4, P4.T5.

  Tests: 421 (up from 337 / +84). New test files:

  - `flavor/flavor.test.ts` (18 cases)
  - `log/log.test.ts` (12 cases)
  - `miner/miner.test.ts` (9 cases)
  - `widget/widget.test.ts` (11 cases)
  - `validate/code.test.ts` (13 cases)
  - `validate/cross-ref.test.ts` (10 cases)
  - `authoring/plan.test.ts` (6 cases)

  All source files under the 400-line cap.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Phase 3 + 4 completion — flavor switcher, test runner, SDK
  revalidation, memory extractor, miner integration.

  Library additions across this batch:

  - **Test runner** (`testing/runner.ts`, `testing/synthetic.ts`):
    `runBundleTests` drives a bundle's declared `manifest.tests` against
    the existing `ExtensionRuntime`. Matchers: mimeType / byte range /
    regex / jsonShape. Synthetic fixtures provide a content-free
    `bim` ctx with `query.byType` + `query.count` so tests can run
    without real IFC files. Canonical residential-small /
    office-medium / empty-model included.
  - **Dry-run profile** (`dryrun/profile.ts`): RFC §02.5 budgets
    (25 % memory, 50 % CPU of production) for the authoring loop's
    transient runtime.
  - **SDK version + revalidation** (`host/sdk-version.ts`,
    `host/sdk-revalidate.ts`): hand-rolled semver-lite matcher and the
    revalidate orchestrator that re-runs manifest tests for every
    installed extension whose engine range no longer matches the
    candidate SDK.
  - **Flavor switcher** (`flavor/switcher.ts`): three-step
    enable/disable/load orchestration with full rollback on any failure
    (deactivate throw, reload returning false, pointer-write failure).
  - **Memory extractor** (`flavor/memory-extractor.ts`): rule-based
    preference scanner over chat transcripts with a strict content
    blocklist (GUIDs, paths, emails, API keys). `mergeIntoOverlay`
    seeds a Preferences section and deduplicates.
  - **Eval suite** (`eval/loops.test.ts`): end-to-end coverage of the
    three §06 loops — planted-pattern miner, memory-extractor leak
    prevention, SDK-update flagging.

  Test count: 558 across 49 files, all passing.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Phase 5 prototype — Ed25519 signing for extension bundles.

  The hosted registry is gated on a decision criterion (50 flavors / 10
  authors before opening), but the cryptographic kernel ships today so
  the design isn't abstract and authors can sign bundles before any
  registry exists.

  New design doc:
  `docs/architecture/ai-customization/10-registry-and-signing.md` —
  distribution threat model, signing scheme, key management, signed
  envelope shape, verification flow, registry architecture sketch,
  trust UX (TOFU), revocation, phase 5 build plan, non-goals, open
  questions.

  New `@ifc-lite/extensions/signing` module:

  - **Keys** — `generateKeyPair`, `exportPublicKey`, `exportPrivateKey`,
    `importPublicKey`, `importPrivateKey`, `fingerprintFromBytes`.
    Uses WebCrypto Ed25519 (Node ≥ 18.17, modern browsers). Keys
    serialise as `.iflk` JSON files with format/version/algorithm
    discriminator. Fingerprints are colon-separated SHA-256 of the
    raw 32-byte public key.
  - **Canonical hashing** — `canonicalContentHash` produces a
    deterministic SHA-256 over the bundle's file map. Insertion-order-
    independent; uses ASCII unit/record separators between
    path/bytes/record to make segment boundaries unambiguous.
  - **Sign / verify** — `signBundle` produces a `SignatureBlock`
    committed to the canonical hash. `verifyBundle` recomputes, checks
    format, imports key, runs `crypto.subtle.verify`. Throws
    `SignatureMismatchError` on any failure;
    `SignatureFormatError` for envelope-shape problems;
    `KeyFormatError` for malformed key files.

  `.iflx` envelope extension:

  - Optional `signature` field on pack / unpack.
  - `packBundle(bundle, signature?)` accepts a signature argument.
  - New `unpackBundleWithSignature(bytes)` returns
    `{ bundle, signature? }` so callers (loader, CLI) can verify and
    display the signer fingerprint.
  - Existing `unpackBundle` continues to work — signed bundles unpack
    fine, the signature is silently ignored. Backward-compatible.

  New CLI subcommands under `ifc-lite ext`:

  - `keygen --out <prefix> [--label <name>]` — Ed25519 keypair, writes
    `.public.iflk` and `.private.iflk`. Best-effort POSIX 0600 on the
    private file.
  - `pack <bundle-dir> [--out <bundle.iflx>] [--sign --key <private.iflk>]`
    — pack a bundle directory into `.iflx`, optionally signed.
  - `sign <bundle> --key <private.iflk> [--out <bundle.iflx>]` —
    attach a signature to an existing bundle (directory or unsigned
    `.iflx`).
  - `verify <bundle.iflx> [--key <public.iflk>] [--json]` — inspect
    a `.iflx`, optionally checking the signer matches an expected
    public key. JSON mode emits a structured envelope.

  Package-side housekeeping:

  - `packages/extensions/tsconfig.json`: added `"DOM"` to `lib` so
    WebCrypto types (`CryptoKey`, `CryptoKeyPair`) are available. Was
    already implicitly required for `crypto.subtle` calls in
    `storage/hash.ts`.
  - Top-level barrel exports the new signing surface.

  Tests: 333 (up from 307 / +26). New coverage: keypair generation
  identity, public/private key file round-trip, canonical hash
  determinism and order-independence, sign+verify happy path,
  content tamper detection, contentHash tamper, substituted public
  key, algorithm/format error paths, signed `.iflx` envelope
  round-trip, tamper detection through the pack→unpack→verify chain.
  Smoke-tested end-to-end against the canonical `good` bundle
  fixture.

  Plan tracked in `09-implementation-plan.md` — P5.T2 closed,
  P5.T1/T3-T8 remain gated on the registry decision.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - PR [#690](https://github.com/LTplus-AG/ifc-lite/issues/690) review pass — security and correctness fixes from CodeRabbit.

  Critical / security fixes:

  - **`capability/match.ts`** — universal wildcard target no longer
    bypasses the required-target check. `model.mutate:*` now correctly
    refuses to cover `model.mutate` (no target). The two are
    structurally different and matching them would silently broaden
    authority. Regression test added.
  - **`signing/sign.ts` + `signing/verify.ts`** — `signedAt` is now
    cryptographically bound to the signature via a versioned
    domain-separated message (`iflx-sig\x1fv1\x1f<hash>\x1f<signedAt>`).
    Previously only `contentHash` was signed, so `signedAt` could be
    rewritten post-signing without detection. Regression test added.
  - **`signing/keys.ts`** — `importPrivateKey` now enforces
    `kind: 'private'` and wraps base64 / PKCS#8 parse errors in
    `KeyFormatError` rather than letting them bubble up as raw
    WebCrypto exceptions.
  - **`apps/viewer/src/services/extensions/host.ts`** — install path
    rejects `grantedCapabilities` not declared by the manifest (closes a
    grant-escalation hole if the review screen pre-filled stale state).
  - **`audit/log.ts`** — eviction now uses UTF-8 byte counts (via
    `TextEncoder.encode().byteLength`) instead of UTF-16 string length;
    records are deep-frozen on append so callers can't mutate stored
    events.
  - **`bundle/loader.ts`** — added a 16 MiB aggregate bundle cap during
    directory traversal so a thousand 4 MiB files can't OOM the loader.
  - **`bundle/iflx.ts`** — base64 decode is now strict (matches the
    base64 alphabet + correct padding) so Node's silently-lossy
    `Buffer.from(b64, 'base64')` no longer accepts corrupted bundles.
  - **`migrations/index.ts`** — `manifestVersion` validated as a
    positive integer (rejects `NaN`, `Infinity`, negatives, non-int
    doubles).
  - **`manifest/validate.ts`** — extension id regex dropped the `/i`
    flag so the validator actually enforces the lowercase canonical-id
    promise.
  - **`host/activation.ts`** — extension is marked `activated` only
    after listeners succeed (a throwing listener used to leave the
    extension permanently uneligible to retry). New `activating` flag
    guards against re-entrant double-dispatch.
  - **`host/runtime.ts`** — concurrent `activate()` calls for the same
    id are coalesced via an in-flight Promise map. Previously two
    overlapping calls could both build a sandbox and leak one.
  - **`inference/catalogue.ts`** + **`when/eval.ts`** — own-property
    checks instead of `in` / bracket access. Prototype-pollution-style
    lookups like `toString` now return undefined / no capability.
  - **`when/eval.ts`** — identifier lookup is gated by the v1 allow-list
    even if the context object happens to carry extra keys.

  Correctness / quality fixes:

  - **`apps/viewer/.../host.ts`** — `init()` only sets `initialized=true`
    after `loadAll` + `fire('onStartup')` succeed; uninstall explicitly
    deletes the bundle bytes; enable persists `enabled=true` only after
    the loader successfully brings the extension up (rolls back on
    failure); update path snapshots the previous record + bundle bytes
    and restores them if the new bundle fails to load.
  - **`idb-storage.ts`** — `onblocked` handler on
    `indexedDB.deleteDatabase` so the recovery rebuild can't hang
    forever when another tab holds a connection. Cascade bundle delete
    rewritten to use a dedicated transaction (the previous version's
    `onsuccess` got clobbered by the shared `runStore` helper).
  - **`ext-signing.ts`** — `verify --key <pub>` on an unsigned bundle
    now exits 2 (with structured error in `--json` mode) instead of
    passing silently. `keygen`'s chmod failure logs a warning so users
    on non-POSIX FS aren't quietly left with a 0644 private key.
  - **`bundle/iflx.ts`** — signature envelope re-parse failures log a
    warning instead of silently swallowing.
  - **`ExtensionsPanel.tsx`** — duplicate install submission guard
    (`busy` check in `handleApprove`); enable/disable/uninstall now
    catch rejections and surface a toast.
  - **`useInstalledExtensions.ts`** — `refresh()` wraps `listInstalled()`
    in try/catch (no more unhandled promise rejections).
  - **`useSlotContributions.ts`** — refreshes the snapshot synchronously
    when `host` or `slot` changes, so switching slots doesn't show
    stale contributions until the next registry event.
  - **`ExtensionHostProvider.tsx`** — async `init()` / `dispose()`
    failures are caught and logged.
  - **`sandbox-factory.ts`** — `JSON.stringify` failure in log
    marshalling logs the error instead of silently falling back.
  - **`ViewerLayout.tsx`** — mobile bottom sheet title and close
    handler now include the extensions panel (was missed in the UI
    batch).

  New tests:

  - `capability/match.test.ts` — universal wildcard does NOT cover
    target-less request.
  - `signing/signing.test.ts` — signedAt tamper detected by verify.
  - `host/activation.test.ts` — listener throw leaves extension
    activatable.
  - `host/runtime.test.ts` — concurrent activate() calls coalesce.

  Tests: 337 (up from 333 / +4).
