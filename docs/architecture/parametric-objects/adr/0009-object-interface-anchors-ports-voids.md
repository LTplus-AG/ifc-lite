---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Object interface: anchors, outputs, ports, voids, envelopes, representations

**Release:** v1.0. Voids, outputs, hosts and bindings from one object to another's anchors are v1.1.


## Context and Problem Statement

What does a definition expose to the model around it? Revit uses reference planes and MEP
connectors. ETIM MC defines a fixed frame, numbered ports with connection types, and
envelopes. IFC has `IfcRelVoidsElement` for openings
([01](../research/01-revit-families.md), [05](../research/05-ifcx-ifc-parametrics.md)).

## Considered Options

* A declared interface: anchors, ports, envelopes, outputs and voids
* Faces and edges of the evaluated geometry as references
* No interface; geometry only

## Decision Outcome

Chosen option: "a declared interface". A definition's `interface` declares:

* **anchors**: named points in the object frame (right-handed, Z up). From v1.1 other
  objects bind to anchors, never to faces. Axes, planes and frames as anchors are open.
* **ports**: typed connection frames mapped to `IfcDistributionPort`, with the ETIM port
  code, connection types and nominal size; a cable port may carry voltage, number of phases and
  conductor cross-section (alignment with ETIM features unverified). Fields and which are optional are stated once,
  in the [spec sketch](../spec-sketch.md#ports). The derived record repeats the evaluated
  ports in SI, so readers connect objects without an evaluator.
* **envelopes**: boxes of kind `installation`, `operation`, `maintenance` or `functional`, and
  round `cutOut` cylinders for the opening a recessed product needs, which v1.0 stores but does not
  cut into a host; all baked as invisible `Clearance.<id>` children when the bake profile includes `Clearance`,
  and exported where the target schema has that identifier. The kinds are mapped
  to the ISO 16757-2 space types as in [Envelopes](../spec-sketch.md#envelopes), where `cutOut` has
  none; M0 confirms the mapping.
* **outputs** (v1.1): named values published for dependents, such as a wall's `thickness`.
* **voids** (v1.1): geometry the host loses, baked as the `Void` child.

A definition with `frameConvention: "etim-mc"` follows the ETIM MC origin and axis rules
(X right, Y away from the viewer, Z up; origin at wall contact for surface-mounted objects,
at the intersection of connector centrelines for objects with several connectors). A lint
checks what it can, such as ports lying on the declared axes. Validating ports of a
baked-only instance against its definition is an M1b specification item.

`representations` is a list of `{identifier, targetView?, when?, ops}`; entries with the
same identifier and view merge. Identifiers follow IFC: `Body` and `Clearance` (v1.0),
`FootPrint` and `Annotation` (v1.1), `Axis` (v1.2), as the sketch's
[Representations](../spec-sketch.md#representations) table gives them. Child names are
`<identifier>[@<targetView>][.<part>]`, for example `Body.frameMaterial`. The derived record
and baked children sit on each occurrence, never on the type node; equal bakes share a node
by content path ([0006](0006-always-baked-geometry.md)).

**Hosts and cutting** (v1.1, [spec sketch](../spec-sketch.md#hosts-and-cutting)):

1. Host evaluation produces the uncut `BodyBase` and `interface.outputs`.
2. Openings read the host outputs and produce their `Void`.
3. Cutting produces `Body` = `BodyBase` minus every hosted `Void` at its
   occurrence-to-host transform, in sorted child-path order, listed as the host's `cuts`.

A writer with write authority on the host's layer cuts in the same write as the opening
change. A writer without it writes only the opening; the host is then cut pending, which a
reader sees because `cuts` differs from the composed openings' child paths, `Void`s, digests and transforms
(an opening added, changed or removed). `Body` is
authoritative for display, clash and net quantities; `BodyBase` serves re-cutting, gross
quantities and export. `BodyBase` is written only when the geometry is known to be uncut; otherwise the
record says `baseKnown: false` and removing or moving an opening is refused. The public hello-wall
sample stores its wall already cut.

### Consequences

* Hosting, connection and clash become data other tools read without
  evaluating.
* ETIM port codes and connection types give an MC importer fields to map. A
  real feed's port codes, units and connection types still have to be mapped and checked
  against its class drawing.
* The host's `Body` must be rewritten on every opening change, and stays cut
  pending until someone with authority does it.
