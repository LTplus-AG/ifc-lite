---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Materials, layer sets and profile sets

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

The draft had no material anywhere. Every manufacturer door has frame and panel material
type parameters; takeoff, rendering and IFC export need them; walls need layer sets and
mullions need profile sets (findings P2, G5). ifc-lite's Rust layer slicer refuses layers
with offsets or taper (`rust/geometry` `material_layer_index.rs`, finding G9).

## Considered Options

* Material-slot inputs, `material` on ops, `layerSet` and `profileSet` value types
* Materials as plain string properties
* Materials outside the standard, left to the host tool

## Decision Outcome

Chosen option: "material inputs and set types".

* An input of type `material` holds, in IFCX, the path of an IFCX material node (a node
  with `bsi::ifc::material`, as in hello-wall). Its default in the definition is a
  material reference by `uri` (bSDD or another dictionary); the writer creates or reuses
  a matching material node.
* Every solid op and `element` takes `material`. Baked children are split per material
  slot (`Body.frameMaterial`, `Body.glazingMaterial`) and each inherits its material node
  with `inherits: { "material": <path> }`, the hello-wall pattern.
* `layerSet` is a value type: ordered layers with name, material, thickness expression and
  function (`core`, `finish`, `insulation`, `membrane`), plus a reference-line offset.
  `sweepLayers` evaluates one sweep per layer from offset profiles. The STEP layer slicer
  is not used.
* `profileSet` is a value type: named profiles with materials, swept along a path, for
  mullions and members.
* IFC4 export: `IfcRelAssociatesMaterial` with `IfcMaterial`,
  `IfcMaterialLayerSetUsage` or `IfcMaterialProfileSetUsage`.

### Consequences

* Good, because takeoff and rendering read materials without evaluating.
* Good, because layered walls with offsets work, which the slicer path cannot do.
* Bad, because per-layer sweeps produce more solids than a sliced body.
* Bad, because material inputs feed body-sharing hashes, so two colours of one window are
  two bodies.
