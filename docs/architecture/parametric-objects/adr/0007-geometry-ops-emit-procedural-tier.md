---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Geometry ops emit IFCX procedural records; the mesh is derived

## Context and Problem Statement

What does a definition's geometry graph produce? Public IFC5 work proposes procedural
geometry as a tier above meshes, with the mesh always derivable
([IFC5-development PR #93, PR #130](../research/05-ifcx-ifc-parametrics.md)). ifc-lite's
Rust kernel already implements the IFC procedural vocabulary.

## Considered Options

* Ops emit IFCX procedural-tier records; mesh derived from them
* A standard-specific CSG and sketch op set
* Ops emit meshes directly

## Decision Outcome

Chosen option: "procedural-tier records". The v1 op catalogue mirrors IFC geometry:
parameterised profiles, arbitrary profiles from point lists, extrude, revolve, sweep along
a path, boolean difference/union, half-space clip, mapped instance, plus `repeat`
([0012](0012-bounded-iteration-and-generated-identity.md)) and `section` for plan
representations. Ops address named anchors and op outputs, never faces or edges.

### Consequences

* Good, because output is plain IFC geometry and IFC4 export is a lowering, not a
  conversion ([0015](0015-ifc4-export.md)).
* Good, because the existing Rust kernel evaluates it once a STEP-free entry exists
  ([0014](0014-ifcx-native-authoring-in-ifc-lite.md)).
* Bad, because the procedural tier's IFCX key names are not settled. ifc-lite keeps them
  behind its IFCX adapter until they are; until then only the mesh is written to files.
