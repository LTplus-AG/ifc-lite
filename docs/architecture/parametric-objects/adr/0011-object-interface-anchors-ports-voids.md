---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Object interface: anchors, outputs, ports, voids, envelopes, representations

**Release:** v1.0. Voids, outputs and hosts are v1.1.

Decided in review rounds 1 to 3; awaiting owner review. The original decision was accepted
on 2026-12-04; amendments are listed at the end.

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
* **ports**: `{frame, domain, flow, system?, connection, size}`, mapped to
  `IfcDistributionPort`. The derived record repeats the evaluated ports in SI, so readers
  connect objects without an evaluator ([spec sketch](../spec-sketch.md#ports)).
* **envelopes**: kinds `installation`, `operation`, `maintenance`.
* **outputs** (v1.1): named values published for dependents, such as a wall's `thickness`.
* **voids** (v1.1): geometry the host loses, baked as the `Void` child.

`representations` is a list of `{identifier, targetView?, when?, ops}`; entries with the
same identifier and view merge. Identifiers follow IFC: `Body`, `Axis`, `FootPrint`,
`Annotation`, `Clearance`. Child names are `<identifier>[@<targetView>][.<part>]`, for
example `Body.frameMaterial` or `FootPrint@PLAN_VIEW`. The derived record and baked
children sit on each occurrence, never on the type node; equal bakes share a node by
content path ([0008](0008-always-baked-geometry.md)).

**Hosts and cutting** (v1.1, [spec sketch](../spec-sketch.md#hosts-and-cutting)):

1. Host evaluation produces the uncut `BodyBase` and `interface.outputs`.
2. Openings read the host outputs and produce their `Void`.
3. Cutting produces `Body` = `BodyBase` minus every hosted `Void` at its
   occurrence-to-host transform, in sorted child-path order, listed as the host's `cuts`.

A writer with write authority on the host's layer cuts in the same write as the opening
change. A writer without it writes only the opening; the host is then cut pending, which a
reader sees because a composed `Void` is missing from `cuts`. Evaluating readers cut in
memory under budget; any party with write authority on the host rebakes at its next save.
`Body` is authoritative for display, clash and net quantities; `BodyBase` serves re-cutting,
gross quantities and export. `BodyBase` is written only when the geometry is known to be
uncut; otherwise the record says `baseKnown: false` and opening deletes are refused.
hello-wall stores the wall already cut and ifc-lite never subtracts on load
(`rust/imported-geometry/src/graph.rs:251-263`).

### Consequences

* Good, because hosting, connection and clash become data other tools read without
  evaluating.
* Bad, because the host's `Body` must be rewritten on every opening change, and stays cut
  pending until someone with authority does it.

## Amendments

Round 1 (findings T4, T14, G2, G11, L14, P3): IFC representation identifiers; handedness
convention; voids follow hello-wall; overshoot.

Round 2 (R2-7, R2-8): `interface.outputs`; two-step `BodyBase`/`Body` cutting; port schema;
one representation shape with `targetView` and child naming.

Round 3 (R3-1, R3-3, R3-4): records and bodies on occurrences; cut pending, `Body` and
`BodyBase` uses, `baseKnown`; ports in the derived record; hosts marked v1.1.
