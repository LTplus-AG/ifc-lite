---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Materials, layer sets and profile sets

**Release:** v1.0 for material inputs and per-part materials. `layerSet`, `profileSet`,
`sweepLayers`, joins and clips are the proposed v1.2 approach (design direction only).

## Context and Problem Statement

Manufacturer doors carry frame and panel material parameters. Takeoff, rendering and IFC
export need materials, walls need layer sets and mullions need profile sets. Existing layer
slicers can refuse layers with offsets or taper
([implementation plan](../implementation.md#hosts-joins-and-diagnostics-v11-v12)).

## Considered Options

* Material inputs, `material` on ops, `layerSet` and `profileSet` input types
* Materials as plain string properties
* Materials left to the host tool

## Decision Outcome

Chosen option: "material inputs and set types".

* An input of type `material` is stored in IFCX as an Object `{"ref": <path>}` (schema
  Object with a String `ref`) naming an IFCX material node, a node with
  `bsi::ifc::material`. Its default in the definition is a dictionary `uri` (bSDD or
  another); the writer creates or reuses a matching material node. Its path is the writer's
  choice, so `inputsHash` and `sourceHash`, which hold that path, compare within a file and
  its layers, not across writers.
* Every solid op and `element` takes `material`. Baked children are split per part: an op
  whose `material` is a bare reference to a material input belongs to the part named
  after that input (`Body.frameMaterial`); any other expression needs an explicit `part`.
  A representation that resolves to one part is stored unsplit under its own identifier.
  Each part inherits its material node.
* (v1.2) `layerSet` is an input type, not a value type for derived values or table columns:
  layers listed exterior first, each with name, material, thickness and function (`core`,
  `finish`, `insulation`, `membrane`). `sweepLayers` sweeps one rectangle per layer along a
  path from a reference offset. The STEP layer slicer is not used.
* (v1.2) Joins arrive as context records `{end, plane: {point, normal}, mode: butt | miter}`.
  Solid ops take `clips: list<plane>`. Layer-priority cleanup (core joins core, finishes
  wrap) is not part of any v1.x release.
* (v1.2) `profileSet` is an input type, like `layerSet`: named profiles with materials, swept
  along a path, for mullions and members. Its encoding is an M3 deliverable.
* IFC4 export uses `IfcRelAssociatesMaterial`. A body with one material gives `IfcMaterial`,
  one with several an `IfcMaterialConstituentSet`, whatever the class
  ([export mapping](../export-ifc4.md#materials-classification-library-reference)). (v1.2)
  Layer and profile sets give `IfcMaterialLayerSetUsage` or `IfcMaterialProfileSetUsage`.

### Consequences

* Takeoff and rendering read materials without evaluating.
* Material inputs enter the baked content, so two colours of one window are two baked
  nodes.
* In the proposed v1.2 approach, layered walls with offsets would work, which the slicer
  path cannot do; per-layer sweeps would produce more solids than a sliced body, and walls
  would meet with plane clips only.

### More Information

The material input is in the [spec sketch](../spec-sketch.md#inputs) and its carrier under
[IFCX carrier](../spec-sketch.md#ifcx-carrier).
Export rules are in [0012](0012-ifc4-export.md).
