---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Object interface: anchors, ports, voids, envelopes, representations

Decided in hillclimb round 1; awaiting owner review. The original decision was accepted
on 2026-12-04; round 1 amendments are listed at the end.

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
* **ports**: typed connection points with position, direction, domain and flow direction.
* **voids**: geometry the host loses, baked as the occurrence's invisible `Void` child.
* **envelopes**: kinds `installation`, `operation`, `maintenance`.
* **representations** with IFC identifiers: `Body`, `Axis`, `FootPrint`, `Annotation`,
  `Clearance`; detail levels as an open list.

### Consequences

* Good, because hosting, connection and clash become data other tools read without
  evaluating.
* Bad, because the host's cut body must be rewritten on every opening change (below).

## Amendments

Round 1 (findings T4, T14, G2, G11, L14, P3). Representation identifiers follow IFC
(`Plan` is gone; 2D is in [0022](0022-2d-symbols-and-representations.md)). Handedness:
X along the width, Y from the host's exterior face inwards, so +X is right as seen from
the exterior; `left`/`right` options name the hinge side seen from there (own convention,
to check against EN 12519). Mirroring is in [0025](0025-geometric-types-and-transforms.md).

**Voids follow hello-wall.** In `apps/viewer/public/samples/hello-wall.ifcx` each window
is a child of the wall and inherits a type whose children are `Void`, `Frame` and
`Glazing`. The Void mesh spans y -0.6..0.6 against a 0.1 m wall and carries
`usd::usdgeom::visibility: invisible`. The wall's Body is stored already cut (72 points,
52 triangles; an uncut box has 8 and 12). ifc-lite never subtracts it: the visibility
token is passed through (`packages/ifcx/src/imported-graph-source.ts:25-31`) and the
imported graph program skips invisible frames' meshes
(`rust/imported-geometry/src/graph.rs:251-263`). There is no boolean on IFCX load.

**Host-cut rule.** The cut is a write-time duty.

1. Readers never subtract a Void. They draw the host's stored Body and hide the Void.
2. A write that changes a Void under a host (place, move, resize, delete) or changes the
   host writes the host's re-cut Body in the same layer, marked `ifclite::param::baked`.
3. A parametric host evaluates its Body, then subtracts its children's Void outputs. The
   sorted (child path, Void `outputDigest`) list enters its `sourceHash`. Voids are
   boolean operands, not context values.
4. A non-parametric host: on its first cut the writer stores the uncut body once as an
   invisible baked child `BodyBase` and re-cuts from it. Own proposal, unproven.
5. An evaluating reader that finds the composed Void children differ from the host's cut
   list (another party added a window) marks the host stale.
6. Voids overshoot the host by at least 1 mm per touching face. IFC4 export writes
   `IfcOpeningElement`, `IfcRelVoidsElement` and `IfcRelFillsElement`.
