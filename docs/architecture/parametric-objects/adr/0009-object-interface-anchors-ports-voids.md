---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Object interface: anchors, outputs, ports, voids, envelopes, representations

**Release:** v1.0. Voids, outputs and hosts are v1.1.

**Awaiting owner ratification:** review added the ETIM port fields, `Clearance` envelopes and
the `BodyBase`/`Body` cutting of hosts.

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

* **anchors**: named points, axes, planes and frames in the object frame (right-handed,
  Z up). Other objects bind to anchors, never to faces.
* **ports**: `{frame, domain, flow, system?, code?, connectionTypes[], nominalSize?, size}`,
  mapped to `IfcDistributionPort`. `code` is the ETIM port code; `connectionTypes` lists
  ETIM connection type URIs; `nominalSize` is the trade size as text. The derived record
  repeats the evaluated ports in SI, so readers connect objects without an evaluator
  ([spec sketch](../spec-sketch.md#ports)).
* **envelopes**: boxes of kind `installation`, `operation`, `maintenance` or `functional`,
  baked as invisible `Clearance.<id>` children and exported where the target schema has the
  `Clearance` identifier.
* **outputs** (v1.1): named values published for dependents, such as a wall's `thickness`.
* **voids** (v1.1): geometry the host loses, baked as the `Void` child.

A definition with `frameConvention: "etim-mc"` follows the ETIM MC origin and axis rules
(X right, Y away from the viewer, Z up; origin at wall contact for surface-mounted objects,
at the intersection of connector centrelines for objects with several connectors). A lint
checks what it can, such as ports lying on the declared axes. Validating ports of a
baked-only instance against its definition is an M1b specification item.

`representations` is a list of `{identifier, targetView?, when?, ops}`; entries with the
same identifier and view merge. Identifiers follow IFC: `Body`, `FootPrint`, `Annotation`,
`Clearance`, with `Axis` reserved and not baked in v1.0. Child names are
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
reader sees because a composed `Void` is missing from `cuts`. `Body` is authoritative for
display, clash and net quantities; `BodyBase` serves re-cutting, gross quantities and
export. `BodyBase` is written only when the geometry is known to be uncut; otherwise the
record says `baseKnown: false` and opening deletes are refused. hello-wall stores the wall
already cut, and ifc-lite's IFCX geometry path (`rust/imported-geometry/src`) contains no
boolean step, so nothing is subtracted on load.

### Consequences

* Good, because hosting, connection and clash become data other tools read without
  evaluating.
* Good, because ETIM port codes and connection types let a manufacturer's MC data map onto
  ports without translation.
* Bad, because the host's `Body` must be rewritten on every opening change, and stays cut
  pending until someone with authority does it.
