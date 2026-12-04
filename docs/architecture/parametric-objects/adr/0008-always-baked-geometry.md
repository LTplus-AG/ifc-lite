---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Every instance stores evaluated geometry with its hashes

**Release:** v1.0.

Decided in review rounds 1 to 3; awaiting owner review. The original decision ("always
baked") was accepted on 2026-12-04; amendments are listed at the end.

## Context and Problem Statement

Readers without an evaluator must still show the object. Every system that survived
stores evaluated geometry next to the recipe: DWG dynamic blocks, PythonParts, NISTIR
7433's dual model; USD procedurals without baked fallbacks show nothing
([03](../research/03-bricscad-autocad.md), [04](../research/04-catia-mcad-codecad.md),
[07](../research/07-ecosystem-runtime.md)).

## Considered Options

* Always baked
* Baked optional
* Never baked

## Decision Outcome

Chosen option: "always baked". Each baked representation is a child node of the
occurrence, marked `ifclite::param::baked: {outputDigest}`. The occurrence carries an
`ifclite::param::derived` record with `inputsHash`, `sourceHash`, a per-representation
`outputDigest` map, evaluator id, language version, resolved context, ports and an
informational `tolerance`. Preimages are in the [spec sketch](../spec-sketch.md#hashes);
all are SHA-256 over RFC 8785, written `sha256-<hex>`.

* **Content paths.** A baked node's path is UUIDv5 over `"baked/" + outputDigest`, so equal
  geometry is one node and different bytes never share a path. The body key is a local
  cache key only.
* **Three claims**: byte consistency, input match, local output comparison. No hash says
  how geometry was made, who made it, that it is current or that it may be reused. Result
  caches hold only output this evaluator computed.
* **Recheck rule.** An `inputsHash` mismatch is a recheck trigger, not an error. An
  evaluating writer recomputes `sourceHash`; if it is unchanged it refreshes the stamp
  without re-meshing. A reader without an evaluator detects only raw input changes on the
  node.
* **Layer hashing.** Derived records, markers and mesh payloads are ordinary hashed layer
  data, so a layer id covers geometry. Canonical layer hashing is unchanged. ifc-lite layer
  ids keep their own scheme and are not part of the standard.
* **Stale state** is `ifclite::param::stale: {status: stale | failed, reason}`. An
  evaluator failure keeps the stored body and adds a diagnostic; nothing is rolled back.
* **Federation and merge.** A party writes derived records and baked nodes only in its own
  layers. Derived records never conflict; a merge that changes a node's inputs drops its
  record and marks it stale. Evaluating readers re-evaluate stale instances in memory
  under budget; the owner rebakes at its next save.

Code changes:

1. `rust/param` computes every ifcx-param hash. A small `packages/ifcx` module (proposed
   `src/param/inputs-hash.ts`) computes `inputsHash` for readers without an evaluator.
2. One `packages/ifcx` verifier (proposed `checkBakedNodes`) recomputes each baked child's
   digest and compares it with the path, marker and record, within the intake limits
   ([0026](0026-resource-limits.md)). It runs at `packages/collab-server/src/layer-registry.ts:141`,
   `packages/collab-server/src/layer-registry-fs.ts:134`,
   `packages/cli/src/commands/layer-store.ts:205` and
   `apps/viewer/src/lib/layers/browser-store.ts:128`, and before baked geometry is used for
   analysis or export.
   A mismatch withholds that geometry from analysis and export.
3. `bake.ts:28` (`BAKE_STRIPPED_PREFIXES`) is unchanged; a test pins bake keeping the param
   keys. `materializeNode` (`bake.ts:86`) gets a param-aware path that keeps `inherits`
   (on `ComposedNode`, `types.ts:113`) and writes only own attributes.
4. The merge rule lands in `packages/merge/src/component-state.ts:257`; the collaboration
   seed strips mesh payloads.

### Consequences

* Good, because every IFCX reader works on day one.
* Good, because a layer id covers geometry with no special hashing rule.
* Bad, because files are larger; content paths share equal bakes.
* Bad, because federated edits leave other parties' instances stale until they save.

## Amendments

Round 1 (findings A4, A5, A13, L12, S4, S5, T9, P11): three hashes; body sharing; bake
profile; stale state as data.

Round 2 (R2-3, R2-6): derived record hashed; per-representation `outputDigest`;
"verified" is local; no party writes in another party's layer.

Round 3 (R3-2, R3-6): mesh payloads are hashed again (the round 2 exclusion is withdrawn);
paths come from `outputDigest`; recheck rule; one verifier at four sites; merge rule.
