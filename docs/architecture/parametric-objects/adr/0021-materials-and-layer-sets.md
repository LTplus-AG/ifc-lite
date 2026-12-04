---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Materials, layer sets and profile sets

**Release:** v1.0. `layerSet`, `profileSet`, `sweepLayers` and joins are v1.2.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

The draft had no material anywhere. Every manufacturer door has frame and panel material
type parameters; takeoff, rendering and IFC export need them; walls need layer sets and
mullions need profile sets. ifc-lite's Rust layer slicer refuses layers with offsets or
taper (`rust/geometry` `material_layer_index.rs`).

## Considered Options

* Material-slot inputs, `material` on ops, `layerSet` and `profileSet` value types
* Materials as plain string properties
* Materials outside the standard, left to the host tool

## Decision Outcome

Chosen option: "material inputs and set types". Detail is in the
[spec sketch](../spec-sketch.md#layer-set-and-join-clips).

* An input of type `material` is stored in IFCX as an Object `{"ref": <path>}` (schema
  Object with a String `ref`) naming an IFCX material node (a node with `bsi::ifc::material`, as in hello-wall). Its default in
  the definition is a reference by `uri` (bSDD or another dictionary); the writer creates
  or reuses a matching material node.
* Every solid op and `element` takes `material`. Baked children are split per part: an op
  whose `material` is a bare reference to a material input belongs to the part named after
  that input (`Body.frameMaterial`); any other expression needs an explicit `part`. A
  representation that resolves to one part is stored unsplit as `Body`. Each part
  inherits its material node, the hello-wall pattern.
* `layerSet` is a value type: layers exterior first with name, material, thickness and
  function (`core`, `finish`, `insulation`, `membrane`). `sweepLayers` sweeps one
  rectangle per layer along a path from a reference offset. The STEP layer slicer is not
  used.
* Joins arrive as context records `{end, plane: {point, normal}, mode: butt | miter}`;
  solid ops take `clips: list<plane>`. Layer-priority cleanup (core joins core, finishes
  wrap) is out of v1.
* `profileSet` is a value type: named profiles with materials, swept along a path, for
  mullions and members. Its encoding is an M3 deliverable.
* IFC4 export: `IfcRelAssociatesMaterial` with `IfcMaterial`,
  `IfcMaterialLayerSetUsage` or `IfcMaterialProfileSetUsage`; windows and doors use
  `IfcMaterialConstituentSet`.

### Consequences

* Good, because takeoff and rendering read materials without evaluating.
* Good, because layered walls with offsets work, which the slicer path cannot do.
* Bad, because per-layer sweeps produce more solids than a sliced body.
* Bad, because material inputs enter the baked content, so two colours of one window are
  two baked nodes.
* Bad, because v1 walls meet with plane clips only, not layer-priority cleanup.

## Amendments

Round 2 (R2-8, R2-9): materials stored as References; `layerSet` IFCX encoding; join
record and `clips`; layer-priority cleanup deferred; constituent sets for windows.

Round 3 (R3-1, R3-4): materials are `{ref}` Objects, not References; part rule for
splitting; set types marked v1.2.
