---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Geometry ops emit procedural records; the mesh is derived

**Release:** v1.0. The release of each op and op member is in the spec sketch's
[Ops](../spec-sketch.md#ops) table.


## Context and Problem Statement

What does a definition's geometry graph produce? IFC5's draft PR #93 covers 2D
profiles and the open PR #130 proposes a mesh tier; neither is part of IFCX today
([proposal](../proposal.md#relation-to-existing-work)). Whether procedural geometry is planned for
the IFC5 core schema is the one question asked of the IFCX group
([proposal](../proposal.md#questions-for-the-ifcx-group)). The Rust kernel of ifc-lite, an
open-source IFC toolkit, already implements the IFC procedural vocabulary.

## Considered Options

* Ops emit procedural records in ifcx-param's own schema; the mesh is derived from them
* A standard-specific CSG and sketch op set
* Ops emit meshes directly

## Decision Outcome

Chosen option: "procedural records". ifcx-param defines its own procedural record schema.
Profile records reuse PR #93's 2D profile shapes; solid, boolean and structure records are
ifcx-param's own until IFC5 defines them. Records are internal to the evaluator: files
store meshes ([0006](0006-always-baked-geometry.md)). Ops address named anchors and op
outputs (from v1.1 also datums), never faces or edges.

The ops (profiles, solids and structure), their common members and the members of each op
are in the [spec sketch](../spec-sketch.md#ops). Later groups: `place`, `mirror`, `element`
and the 2D ops `line`, `arc` and `polyline` ([0016](0016-2d-symbols-and-representations.md))
in v1.1; `sweep`, `sweepLayers`, `polyline3` and `clips: list<plane>` on solids in v1.2
([0015](0015-materials-and-layer-sets.md)). `fill`, `textAnchor` and an optional derived
`section` are named but pending: they have no members yet, so no release allows them. The v1.0
worked examples are a wall-hung basin and a pipe elbow ([examples](../examples/README.md)).
The member lists there are closed in every release; defaults and the remaining signatures are
[open items](../spec-sketch.md#annex-c-open-items) for M0; what `place`, `mirror` and `element`
produce is open for M2.

**Supplied meshes.** The v1.0 op `mesh` places a mesh the publisher supplies, such as a moulded
basin, named by its mesh digest in the definition or through an input a catalog row sets. No input
deforms it: it may be placed by a rigid frame and unioned with generated geometry, and it is
never in a `difference` operand at any depth reached through ops and `use` with `ref`; the check
is static and counts branches not taken. A mesh reached through a `use` with `slot` is not yet
decided. Its bytes travel in the file bundle or the content-addressed cache by digest, and
the stamp lists the digest under `dependencies.meshes`
([Supplied meshes](../spec-sketch.md#supplied-meshes)). Open details are
[Annex C](../spec-sketch.md#annex-c-open-items) item 51.

**Kernel.** A kernel meshes records under the segment-count rules
([0004](0004-numeric-determinism.md)) and the [mesh rules](../spec-sketch.md#meshes), both
placeholders until M0. A boolean the kernel rejects is an evaluation
error; a boolean cancelled by a work budget leaves the instance pending
([0017](0017-resource-limits.md)). For ifc-lite, M0 will determine what the existing public
geometry API can support, including budget-failure reporting; the per-op mapping is in the
[implementation plan](../implementation.md#geometry-through-the-public-api). None of this
has run.

### Consequences

* The proposed exporter maps supported extrusions to `IfcExtrudedAreaSolid`
  and can use stored meshes for other bodies under its export rules
  ([0012](0012-ifc4-export.md)).
* The record schema is independent of any one kernel.
* The record schema does not wait on IFCX; only the stored mesh does.
* ifcx-param owns a record schema that may diverge from what IFC5 adopts.
* Moulded products can be shown in v1.0 through supplied meshes, but their parameters cannot
  reshape them; only generated geometry follows the inputs.
