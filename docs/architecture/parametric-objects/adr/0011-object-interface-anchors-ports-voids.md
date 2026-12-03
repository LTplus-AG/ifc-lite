---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Object interface: anchors, ports, voids, envelopes, representations

## Context and Problem Statement

What does a definition expose to the model around it? Revit uses reference planes and MEP
connectors; ETIM MC defines a fixed frame, numbered ports with direction, and
installation and functional envelopes; IFC has `IfcRelVoidsElement` for openings
([01](../research/01-revit-families.md), [05](../research/05-ifcx-ifc-parametrics.md)).

## Decision Outcome

A definition's `interface` declares:

* **anchors**: named points, axes and planes in the object frame (right-handed, Z up, ETIM
  MC origin rules where a class exists). Other objects bind to anchors, never to faces.
* **ports**: typed connection points with position, direction, domain and flow direction,
  generalised from MEP connectors.
* **voids**: geometry the host subtracts, emitted as an IFCX opening element related to the
  host and as `IfcRelVoidsElement` on IFC4 export.
* **envelopes**: installation, operation and maintenance clearances for clash and
  accessibility checks.
* **representations**: named contexts (`Body`, `Plan`, `Axis`, `Clearance`, and detail levels
  as an open list, not three fixed levels).

### Consequences

* Good, because hosting, connection and clash become data that other tools can read
  without evaluating.
* Bad, because plan symbols need a rule: derived by `section`, authored separately, or
  both with a consistency check (plan O4).
