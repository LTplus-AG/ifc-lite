---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Every successfully evaluated instance stores its geometry with its hashes

**Release:** v1.0.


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

Chosen option: "always baked": every successfully evaluated instance stores its geometry. Each baked
representation is a child node of the occurrence, marked `ifclite::param::baked: {outputDigest}`.
The occurrence carries an `ifclite::param::derived` record with `inputsHash`, `sourceHash`, a
per-representation `outputDigest` map, `dependencies`, evaluator id, language version and a
`tolerance` whose meaning is open ([Annex C](../spec-sketch.md#annex-c-open-items)); resolved
context and ports only when the [role table](../spec-sketch.md#ifcx-carrier) requires them. Preimages are in the [spec
sketch](../spec-sketch.md#hashes); all are SHA-256 over RFC 8785, written `sha256-<hex>`.

* **Output digest.** Computed over the baked node's own attributes in layer-composed form,
  marker excluded, and its own `inherits` (`{}` when absent). Writing and verification use
  this one rule. A node that a baked node inherits from carries no geometry, visibility or
  transform attributes, which verification checks.
* **Content paths.** A baked node's path is UUIDv5 over `"baked/" + outputDigest`, so identical
  canonical node payloads, including inheritance references, share one path. Distinct projections
  get distinct paths only as far as SHA-256 and UUIDv5 resist collisions; a reader compares the full
  digest, never the path alone.
* **What is baked.** The v1.0 bake profile holds `Body` and `Clearance` only. `Body` is required
  only when the definition's Body representation yields geometry; output made only of
  child elements is allowed. When the effective profile includes `Clearance`, each declared
  envelope is baked as `Clearance.<id>`, invisible, with kind `installation`, `operation`,
  `maintenance` or `functional`, mapped to the ISO 16757-2 space types in the
  [proposal](../proposal.md#iso-16757-and-vdi-3805) (M0 confirms the mapping);
  otherwise no envelope is baked. A failed first evaluation stores no body, is reported as a
  diagnostic and, when the writer saves, gets the `failed` marker (below).
* **Dependencies.** The stamp lists the document digests of the definition, of every data
  package it read and of each nested definition by use-site address. A reader without an
  evaluator can check that the raw inputs match and that each listed document's bytes match
  its pinned digest. It cannot check that the list is complete, that context is current, or
  that the bake is correct.
* **Recheck rule.** An `inputsHash` mismatch is a recheck trigger, not an error. An
  evaluating writer recomputes `sourceHash`; if it is unchanged it refreshes the stamp
  without re-meshing. What `inputsHash` covers is stated in the sketch's
  [Hashes](../spec-sketch.md#hashes) section.
* **Reader status.** A reader reports `current` only after evaluating locally against its
  pin list. A reader that only checks stamps and digests, or skips the digest check,
  reports `unverified`. An instance that is never evaluated, for example because its definition
  cannot be loaded, resolved or pinned, is `not evaluable`; a reader computes that status and
  never stores it ([instance status](../spec-sketch.md#instance-status)).
* **Stale state** is the marker `ifclite::param::stale: {status: stale | failed, reason}`,
  which any party may set in its own layer; a reader takes the topmost opinion. A failure
  keeps the stored body and is reported as a diagnostic. After a failed first evaluation a
  writer that saves MUST write the `failed` marker, so a reader can tell the instance from one
  that waits; after a later failure it may ([marker rule](../spec-sketch.md#instance-status)). Re-evaluation masks the occurrence's
  reference to a stale shared baked node. No per-layer operation removes a shared baked
  node; removal is a compaction over the composed stack.
* **Federation and merge.** A party writes derived records and baked nodes only in its own
  layers. A merge that changes a node's inputs keeps its record and marks it stale.
  Evaluating readers re-evaluate stale instances in memory under budget; the party that wrote
  the record rebakes at its next save. Detecting stale and cut pending instances is the
  extension reader's job: it compares composed inputs, voids, placements and stamps, and keeps
  the old host body until the party that wrote the host recuts. Layer order is explicit, and a
  removed node's children are not shown ([federation](../spec-sketch.md#federation-and-merge)).
* **Layer hashing.** Records, markers and meshes are ordinary layer data, so a layer id
  covers geometry. Canonical layer hashing is unchanged.

A reader that uses stored geometry for analysis or export recomputes each baked node's
digest first and withholds geometry that does not match. ifc-lite's code changes are in the
[implementation plan](../implementation.md#layer-hashing-bake-and-verification).

### Confirmation

The sample scripts check the listed hashes, paths and sample cut references
([what was run](../examples/README.md#what-was-run)). Federation, edit and rebake behaviour
and export have no implementation evidence here.

### Consequences

* A reader that ignores the extension can display the stored meshes.
* A layer id covers geometry with no special hashing rule.
* Files are larger; content paths share equal bakes.
* Federated edits leave other parties' instances stale until they save.
