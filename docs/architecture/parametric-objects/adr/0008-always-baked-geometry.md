---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Every instance stores evaluated geometry with its hashes

Decided in hillclimb round 1; awaiting owner review. The original decision ("always
baked") was accepted on 2026-12-04; round 1 amendments are listed at the end.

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
`ifclite::param::baked`; the occurrence carries an `ifclite::param::derived` record with
`inputsHash`, `sourceHash`, `outputDigest`, evaluator id, language version, resolved
context, tolerance and stale state. Whoever writes a parameter writes the regenerated
geometry in the same layer.

### Consequences

* Good, because every IFCX reader works on day one.
* Good, because a re-evaluating reader can check the sender's result.
* Bad, because files are larger; body sharing limits that.

## Amendments

Round 1 (findings A4, A5, A13, L12, S4, S5, T9, P11):

* **Three hashes**, SHA-256 over RFC 8785. `inputsHash`: the composed node's raw
  `ifclite::param::*` identity attributes; any reader can compute it. `sourceHash`:
  the definition's evaluation digest ([0024](0024-parameter-identity-labels-ui.md)),
  language version, normalised resolved values, resolved context,
  nested `use` digests, and a host's cut list. `outputDigest`: canonical baked output per
  representation, so a mesh swapped after the fact is detectable in verify mode. The hash
  binds inputs to output; it does not prove the output is right. ifc-lite's layer ids use
  blake3 ([`canonical.ts`](../../../../packages/ifcx/src/canonical.ts)); this record uses
  SHA-256 because third parties need an algorithm every platform ships.
* **Body sharing.** A baked node's path is a hash over the inputs that reach that
  representation's ops, computed statically from the DAG. Instances with equal inputs
  share one node.
* **Bake profile.** A project declares which representations are baked; Body always is.
* **Stale state** is data: `stale` and a reason in the record, set by the writer that
  detects it and carried into the IFC4 pset. Non-evaluating validators compare
  `inputsHash` and recorded context and warn; evaluating validators error. When party A's
  type edit makes instances in party B's layer stale, A writes their regenerated bodies
  in A's own layer.
* **Key class** (finding A4). Today `canonical.ts:84` drops nodes with
  `ifclite::derived: true` and `canonical.ts:116-131` strips `ifclite::derived*` keys, but
  `bake.ts:28,99` strips the same prefix, so a cache under it would not survive a bake.
  Required changes in `packages/ifcx/src`:
  1. `types.ts`: add both keys to `IFCLITE_ATTR` and a predicate `isHashExcludedKey(key)`
     for `ifclite::derived*` and both keys. `canonical.ts:84` also drops nodes carrying
     `ifclite::param::baked`; `canonical.ts:116-131` strips keys the predicate matches.
  2. `bake.ts:28`: unchanged, since neither key starts with `ifclite::derived`; a test
     pins bake keeping both.
  3. `bake.ts:82-104`: for nodes with own `ifclite::param::` opinions, write `inherits`
     (kept on `ComposedNode`, `types.ts:113`) and only own attributes. Composition sees the
     own set (`composition.ts:153-162`) and drops it, so `ComposedNode` must keep it.
  4. Switch the copies of the prefix test in `packages/merge/src/component-state.ts:257`,
     `packages/mcp/src/tools/layer-ops.ts:137` and
     `packages/cli/src/commands/layer-publish.ts:92` to the predicate.
  Trade-off: a layer id no longer commits to baked geometry; `outputDigest` does.
