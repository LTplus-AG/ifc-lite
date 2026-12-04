---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Every instance stores evaluated geometry with its hashes

Decided in hillclimb rounds 1 and 2; awaiting owner review. The original decision ("always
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

Chosen option: "always baked". Each baked representation is a child node marked
`ifclite::param::baked`. The occurrence carries an `ifclite::param::derived` record with
`inputsHash`, `sourceHash`, a per-representation `outputDigest` map, evaluator id,
language version, resolved context and an informational `tolerance`. Preimages are in the
[spec sketch](../spec-sketch.md#hashes); all are SHA-256 over RFC 8785.

* **Hashes prove consistency, not correctness.** "Verified" is a local result of
  re-evaluating and comparing; it is never stored. Caches hold only local output.
* **Layer hashing.** The derived record and `baked` marker are ordinary hashed data. Only
  the payload (`usd::usdgeom::mesh`, `usd::usdgeom::basiscurves`) of a baked node is left
  out of canonical layer hashing; `outputDigest` binds it, so a layer id covers geometry
  transitively.
* **Body sharing.** A baked node's path is UUIDv5 over its body key, which includes the
  evaluation digests, representation and bake profile.
* **Stale state** is `ifclite::param::stale: {status: stale | failed, reason}`.
  Non-evaluating validators compare `inputsHash` and warn; evaluating validators error.
* **Federation.** A party writes derived records and baked nodes only for nodes in its own
  layer. Instances staled by another layer's type edit stay stale in storage; evaluating
  readers re-evaluate in memory under budget and show pending or failed status when the
  budget runs out; each owner rebakes at its next save.

Code changes:

1. `packages/ifcx/src/canonical.ts`: today `:84` drops nodes with `ifclite::derived: true`
   and `:116-132` strips `ifclite::derived*` keys. Add: on nodes carrying
   `ifclite::param::baked`, omit the two payload keys.
2. `bake.ts:28` (`BAKE_STRIPPED_PREFIXES`) is unchanged, since neither param key starts with
   `ifclite::derived`; a test pins bake keeping both. `materializeNode` (`bake.ts:86`)
   gets a param-aware path that writes `inherits` (kept on `ComposedNode`, `types.ts:113`)
   and only own attributes.
3. No change in `packages/merge/src/component-state.ts:257`,
   `packages/mcp/src/tools/layer-ops.ts:137` or
   `packages/cli/src/commands/layer-publish.ts:92`: they skip only `ifclite::derived*` and
   already keep both keys.
4. The layer store (`packages/cli/src/commands/layer-store.ts`) and the registry
   (`assertPushableLayer`, `packages/collab-server/src/layer-registry.ts:140`) check every
   baked payload against its `outputDigest` on accept.

### Consequences

* Good, because every IFCX reader works on day one.
* Good, because a layer id, and later a signature, covers geometry through `outputDigest`.
* Bad, because files are larger; body sharing limits that.
* Bad, because federated edits leave other parties' instances stale until they save.

## Amendments

Round 1 (findings A4, A5, A13, L12, S4, S5, T9, P11): three hashes; body sharing; bake
profile; stale state as data.

Round 2 (R2-3, R2-6): the derived record is hashed; only the mesh payload is excluded and
bound by `outputDigest`, replacing the round 1 rule that excluded both keys. The round 1
predicate switch in merge, mcp and cli is withdrawn. `outputDigest` is per representation,
no aggregate. "Verified" is local. Federation reversed: no party writes bodies in another
party's layer.
