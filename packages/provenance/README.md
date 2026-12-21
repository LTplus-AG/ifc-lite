# @ifc-lite/provenance

**Research prototype with a FROZEN wire format. Private package, not published to npm.**

A certificate library for proof-carrying model changes, built against the
frozen [node-hash-v0 specification](./SPEC.md).

## Status: 0.2.x, format FROZEN (node-hash-v0 / 1.0.0, 2026-07-25)

- The **node-hash-v0 wire format is FROZEN** as of 2026-07-25 (spec version
  `node-hash-v0` / 1.0.0, [`SPEC.md`](./SPEC.md)). **The freeze
  covers the node-hash wire-format bytes and the v0 verification rules, and
  nothing else** (spec header, "Scope"): the byte encodings, the tagged-hash
  string forms, the `NHV0` header, the kind tags, the sort rules, the
  `node-hash-v0` version string verifiers match on, and the rule that v0
  verification ignores the reserved `signatures` field may no longer change.
  Everything else in this package - including the rest of the `Certificate`
  object's shape, `commutation-v0` (below), and every API name and type - is
  outside the freeze and may still evolve.
- **Change policy:** any wire-format change, however small, requires a new
  versioned spec file (`node-hash-v1.md`, new magic/version byte) and a
  major version bump of `@ifc-lite/provenance`. Golden wire-format vectors
  in `test/golden/` pin the frozen encoding in CI; a golden-vector test
  failure means a wire-format change and must not be "fixed" by regenerating
  the vectors under the v0 name.
- Additive reserved fields (do not alter any hash): `Certificate.signatures`
  (`{alg: 'ed25519', key, sig}`, ignored by v0 verification, spec section 6
  Q5) and `GeometryMeshPayload.semanticHash` (RTC-invariant annotation,
  never folded into the node hash, spec section 6 Q2).
- **Identifier conventions are frozen too** (spec section 3.2.1): IFC names
  are hashed verbatim, with no case folding or aliasing, so the spelling is
  part of the contract. Relationship `relType`/`roleName` use exact IFC
  EXPRESS names (`IfcRelVoidsElement` carries the singular
  `RelatedOpeningElement`), and `element.ifcType` uses the exact EXPRESS
  PascalCase name from `store.entities.getTypeName` (`IfcWallStandardCase`),
  not the uppercase STEP storage spelling.
- **Conformance rules reject payloads the format cannot canonically
  represent** (they move no accepted payload's bytes, so they are not part of
  the frozen encoding): out-of-domain `geometry-mesh` fields (spec section
  3.1), and keyed-set keys that are not unique after NFC normalization -
  duplicate property names, role names, or component keys, including two
  spellings such as `Ä` and `Ä` that share one NFC form. Those
  payloads have no canonical form, so `computeNodeHash` throws
  `AmbiguousSetKeyError` rather than picking an order (spec section 3.2).
- **The commutation certificate versions independently.**
  `commutation-v0` (`src/commutation.ts`) is a separate schema layered on top
  of node hashes, not part of the node-hash-v0 wire format. It may advance to
  `commutation-v1` on its own - that does NOT require node-hash-v1 or a
  wire-format change here (and a future node-hash-v1 does not by itself rev
  the commutation schema). The two version pins are asserted separately in
  `test/frozen-surface.test.ts`.
- The package remains `private: true` (not published to npm). API surface
  (names, types) may still evolve; the WIRE FORMAT may not.
- The package remains experimental, but its frozen wire contract is protected
  by package-local conformance and golden-vector tests.

## Why this package stands alone

The [Provenance tests job](../../.github/workflows/test.yml) runs this
package independently of the viewer and the general Node test shards.
Its [golden vectors](./test/golden-vectors.test.ts) verify all five node
kinds against frozen v0 hashes. The [merge battery](./test/merge-battery.test.ts)
checks the certified merge model. Neither suite needs an application consumer
or an external IFC fixture.

Verified on `main` on 2026-12-19: no workspace package or app depends on this
package. Beyond its own suites and that CI job, `rust/git` follows
`SPEC.md` §3 (departing from it on entity keys), the ifc-git architecture notes
(`docs/architecture/ifc-git/`) build on it, and revert-oracle evidence under
`tests/evidence/` is keyed to its source paths.

## What it does

Pure and store-agnostic (like `@ifc-lite/diff`): it never touches a parser,
WASM, or a renderer. Callers supply node payloads and an async
`nodeId -> payload` resolver.

- `node-hash.ts` - canonical node hashing over the building DAG node kinds
  (geometry mesh, property set, relationship, layer, element).
  `composite-encoding.ts` owns the framing, NFC ordering and duplicate-key
  checks for the four composite kinds.
- `certificate.ts` - `createCertificate` / `verifyCertificate` over an
  application-supplied `NodeResolver`, with claims such as
  subtree-untouched, hash-equality, and scalar-delta.
- `dag-engine.ts` - `ProvenanceDag`, a memoized recompute engine over
  composite nodes with telemetry.
- `merge-model-dag.ts` - canonical bytes and the Merkle root of a merge-model
  state (`canonicalStateBytes`, `buildStateDag`, `hashModelState`).
- `footprint.ts` - AABB footprints and the conflict predicate used by the
  merge model.
- `merge-model.ts` / `merge-battery.ts` / `commutation.ts` - the
  certified-merge soundness model and its test battery.
  `merge-model-hosting.ts` owns hosted-opening containment and void re-cutting.
  `merge-model-footprint.ts` computes merge-op footprints and states the scope
  of the soundness argument.
- `merge-battery-workload.ts` generates the models and operations.
  `merge-battery-schedules.ts` shares the seeded schedule stream between the
  baseline battery and `merge-battery-ablation.ts`.
  `merge-battery-sensitivity.ts` varies scoring and generation semantics across
  the derived-cut sensitivity grid.

## Develop

```bash
pnpm build --filter=@ifc-lite/provenance
pnpm test --filter=@ifc-lite/provenance
```

The package test suite exercises hashing, certificates, incremental
recomputation, conflict footprints, and merge soundness end to end.
