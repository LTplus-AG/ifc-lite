---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFC2x3/IFC4/IFC4.3 export: specific types, mapped items, parameters, library reference

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

Most of the industry reads IFC2x3 and IFC4, and IFC4.3 (ISO 16739-1:2024) is current. Every
authoring tool today exports parametric content as flat geometry and properties, losing
intent ([01](../research/01-revit-families.md)). IFC reserves the `Pset_` prefix for property
sets defined by buildingSMART.

## Considered Options

* Types + representation maps + parameter property set + library reference
* Flat geometry only
* Embed the full definition in the IFC file

## Decision Outcome

Chosen option: "types + maps + parameters + reference". Per-schema rules:

| Concept | IFC4 / IFC4.3 | IFC2x3 |
|---|---|---|
| Type | Specific type entity with `PredefinedType` (`IfcWindowType`, `IfcDoorType`, ...); one per authored IFCX type node | `IfcWindowStyle`, `IfcDoorStyle`, other `*Type` |
| Geometry | Type `RepresentationMaps`; occurrences use `IfcMappedItem` when their body matches the type, own geometry otherwise | same |
| Values | `IfcxParam_Values` (provisional), values with IFC measure types in SI | same |
| Definition | `IfcRelAssociatesLibrary` + `IfcLibraryReference` (Location = URI, Identification = `id@version`), digest in the reference | same |
| Materials | `IfcRelAssociatesMaterial` with `IfcMaterialLayerSetUsage` or `IfcMaterialProfileSetUsage` ([0021](0021-materials-and-layer-sets.md)) | layer set usage |
| Openings | `IfcOpeningElement`, `IfcRelVoidsElement`, `IfcRelFillsElement` | same |
| Ports | `IfcDistributionPort` via `IfcRelNests` on type and occurrence | `IfcRelConnectsPortToElement` |
| Generated children | GlobalId = UUIDv5 from instance GlobalId + op id + key ([0012](0012-bounded-iteration-and-generated-identity.md)) | same |
| Stale state | Carried as a property in `IfcxParam_Values` ([0008](0008-always-baked-geometry.md)) | same |

The adapter is a new module in `packages/create` built on `IfcCreator`, the only
from-scratch STEP writer in the repository ([plan](../plan.md#modules)).

### Consequences

* Good, because IFC readers get correct geometry, typed types, materials and readable
  parameters, and validators accept the property set name.
* Bad, because formulas and tables do not travel in IFC; the definition is fetched by
  reference.
* Bad, because `IfcCreator` needs type products, representation maps, mapped items and
  library references before this works (M1b).

## Amendments

Round 1 ([hillclimb](../hillclimb.md)): `Pset_IfcxParam` renamed to `IfcxParam_Values` and
the definition moved to `IfcRelAssociatesLibrary` (standards 2); specific type entities,
`PredefinedType`, port nesting, IFC4.3, measure types, UUIDv5 GlobalIds and authored type
nodes (standards 5); `IfcRelFillsElement` (standards 4); materials (practitioner 2); stale
state carried into the export (security 5); host module named (architecture 10).
