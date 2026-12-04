---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Object interface: anchors, outputs, ports, voids, envelopes, representations

Decided in hillclimb rounds 1 and 2; awaiting owner review. The original decision was
accepted on 2026-12-04; amendments are listed at the end.

## Context and Problem Statement

What does a definition expose to the model around it? Revit uses reference planes and MEP
connectors; ETIM MC defines a fixed frame, numbered ports with direction, and
installation and functional envelopes; IFC has `IfcRelVoidsElement` for openings
([01](../research/01-revit-families.md), [05](../research/05-ifcx-ifc-parametrics.md)).

## Decision Outcome

A definition's `interface` declares:

* **anchors**: named points, axes, planes and frames in the object frame (right-handed,
  Z up, ETIM MC origin rules where a class exists). Other objects bind to anchors, never
  to faces.
* **outputs**: named values published for dependents, such as a wall's `thickness`.
* **ports**: `{frame, domain, flow, system?, connection, size}`, mapped to
  `IfcDistributionPort`.
* **voids**: geometry the host loses, baked as the `Void` child.
* **envelopes**: kinds `installation`, `operation`, `maintenance`.

`representations` is a list of `{identifier, targetView?, when?, ops}`; entries with the
same identifier and view merge. Identifiers follow IFC: `Body`, `Axis`, `FootPrint`,
`Annotation`, `Clearance`. Child names are `<identifier>[@<targetView>][.<part>]`, for
example `Body.frameMaterial` or `FootPrint@PLAN_VIEW`.

**Voids.** The `Void` is a child of the type and reaches occurrences through `inherits`
when it depends on no instance input or context, as in hello-wall; otherwise it is an
occurrence child. Handedness: X along the width, Y from the host's exterior face inwards;
`left`/`right` name the hinge side seen from the exterior.

**Hosts and cutting** ([spec sketch](../spec-sketch.md#hosts-and-cutting)):

1. Host evaluation produces the uncut `BodyBase` and `interface.outputs`.
2. Openings read the host outputs and produce their `Void`.
3. Cutting produces `Body` = `BodyBase` minus every hosted `Void` at its
   occurrence-to-host transform, in sorted child-path order. The same list is the host's
   `cuts` in `sourceHash`.

The writer that adds, moves or deletes an opening cuts. Readers never cut on load; an
evaluating reader may re-cut in memory when stale. A plain host stores `BodyBase` at its
first cut; moving or deleting an opening without one reports a diagnostic and leaves the
host untouched. hello-wall stores the wall already cut and ifc-lite never subtracts on
load (`rust/imported-geometry/src/graph.rs:251-263`).

### Consequences

* Good, because hosting, connection and clash become data other tools read without
  evaluating.
* Bad, because the host's `Body` must be rewritten on every opening change.

## Amendments

Round 1 (findings T4, T14, G2, G11, L14, P3): IFC representation identifiers; handedness
convention; voids follow hello-wall; host-cut rule as a write-time duty; overshoot.

Round 2 (R2-7, R2-8): `interface.outputs` added; Void placement on type or occurrence
stated; two-step `BodyBase`/`Body` cutting replaces the round 1 rules; plain host deletes
need `BodyBase`; port schema; one representation shape with `targetView` and child naming.
