---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Every successfully evaluated instance stores its geometry with its hashes

**Release:** v1.0.

**Awaiting owner ratification:** baked nodes get content-derived paths, the stamp records its dependencies, and envelopes are baked as `Clearance`.

## Context and Problem Statement

Readers without an evaluator must still show the object. Systems that lasted store
evaluated geometry next to the recipe: DWG dynamic blocks, PythonParts, the dual model of
NISTIR 7433; USD procedurals without baked fallbacks show nothing
([03](../research/03-bricscad-autocad.md), [04](../research/04-catia-mcad-codecad.md),
[07](../research/07-ecosystem-runtime.md)).

## Considered Options

* Always baked
* Baked optional
* Never baked

## Decision Outcome

Chosen option: "always baked": every successfully evaluated instance stores its geometry.
Each baked representation is a child node of the occurrence, marked
`ifclite::param::baked: {outputDigest}`. The occurrence carries an `ifclite::param::derived`
record with `inputsHash`, `sourceHash`, a per-representation `outputDigest` map,
`dependencies`, evaluator id, language version, resolved context, ports and an
informational `tolerance`. Preimages are in the [spec sketch](../spec-sketch.md#hashes); all
are SHA-256 over RFC 8785, written `sha256-<hex>`.

* **Output digest.** Computed over the baked node's own attributes in layer-composed form,
  marker excluded, and its own `inherits` (`{}` when absent). Writing and verification use
  this one rule.
* **Content paths.** A baked node's path is UUIDv5 over `"baked/" + outputDigest`, so equal
  geometry is one node. Distinct projections get distinct paths only as far as SHA-256 and
  UUIDv5 resist collisions; a reader compares the full digest, never the path alone.
* **What is baked.** The v1.0 bake profile holds `Body` and `Clearance`. `Body` is required
  only when the definition's Body representation yields geometry; output made only of
  child elements is allowed. Each declared envelope is baked as `Clearance.<id>`, invisible,
  with kind `installation`, `operation`, `maintenance` or `functional`. `Axis` is not in the
  v1.0 profile. A failed first placement stores no body and a diagnostic.
* **Dependencies.** The stamp lists the document digests of the definition, of every data
  package it read and of each nested definition by use-site address. A reader without an
  evaluator can check those and the raw inputs; it cannot check that the geometry follows
  from them.
* **Recheck rule.** An `inputsHash` mismatch is a recheck trigger, not an error. An
  evaluating writer recomputes `sourceHash`; if it is unchanged it refreshes the stamp
  without re-meshing.
* **Stale state** is `ifclite::param::stale: {status: stale | failed, reason}`. A failure
  keeps the stored body and adds a diagnostic. Re-evaluation masks the occurrence's
  reference to a stale shared baked node; it never removes the shared node.
* **Federation and merge.** A party writes derived records and baked nodes only in its own
  layers. A merge that changes a node's inputs drops its record and marks it stale.
  Evaluating readers re-evaluate stale instances in memory under budget; the owner rebakes
  at its next save.
* **Layer hashing.** Records, markers and meshes are ordinary layer data, so a layer id
  covers geometry. Canonical layer hashing is unchanged.

Planned code changes in ifc-lite:

1. `rust/param` will compute every ifcx-param hash. A small `packages/ifcx` module will
   compute `inputsHash` for readers without an evaluator.
2. One `packages/ifcx` verifier will recompute each baked child's digest against its path,
   marker and record, within the intake limits ([0017](0017-resource-limits.md)). It will
   run in `packages/collab-server/src/layer-registry.ts`, `layer-registry-fs.ts`,
   `packages/cli/src/commands/layer-store.ts` and
   `apps/viewer/src/lib/layers/browser-store.ts`, and before baked geometry is used for
   analysis or export. A mismatch withholds that geometry.
3. `BAKE_STRIPPED_PREFIXES` (`packages/ifcx/src/bake.ts:28`) stays; a test will pin that
   bake keeps the param keys. `materializeNode` (`bake.ts:86`) will gain a param-aware path
   that keeps `inherits` and writes only own attributes.
4. The merge rule will land in `packages/merge/src/component-state.ts`.

### Confirmation

The example generator and an offline recomputation script check these rules on both
example files; [examples/README.md](../examples/README.md#what-was-run) has the counts.

### Consequences

* Good, because a reader that ignores the extension still shows the stored geometry.
* Good, because a layer id covers geometry with no special hashing rule.
* Bad, because files are larger; content paths share equal bakes.
* Bad, because federated edits leave other parties' instances stale until they save.
