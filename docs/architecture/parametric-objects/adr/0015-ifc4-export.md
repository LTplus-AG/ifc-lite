---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFC2x3/IFC4/IFC4.3 export: specific types, mapped items, parameters, library reference

Decided in hillclimb rounds 1 and 2; awaiting owner review.

## Context and Problem Statement

Most of the industry reads IFC2x3 and IFC4, and IFC4.3 (ISO 16739-1:2024) is current. Every
authoring tool today exports parametric content as flat geometry and properties, losing
intent ([01](../research/01-revit-families.md)). IFC reserves the `Pset_` prefix for property
sets defined by buildingSMART. Typed occurrences must use their type's representation maps
when the type has any. IFC openings are implicit booleans the receiver performs, so a host
must be exported uncut.

## Considered Options

* Types + representation maps + parameter property set + library reference
* Flat geometry only
* Embed the full definition in the IFC file

## Decision Outcome

Chosen option: "types + maps + parameters + reference". IFC4 and IFC4.3 ship in M1d,
IFC2x3 in M5 ([plan](../plan.md#milestones)). Per-schema rules:

| Concept | IFC4 / IFC4.3 | IFC2x3 |
|---|---|---|
| Type | `IfcWindowType`, `IfcDoorType`, other specific `*Type`, one per authored IFCX type node, attributes from the definition's `ifc.type` block (`PredefinedType`, `PartitioningType` or `OperationType`, `ParameterTakesPrecedence` = FALSE) | `IfcWindowStyle`, `IfcDoorStyle` (`ConstructionType`, `OperationType`, `ParameterTakesPrecedence` = FALSE, `Sizeable`), other `*Type` |
| Occurrence | `ifc.occurrence` attributes (`OverallWidth`, `OverallHeight`) | same |
| Geometry | The type has `RepresentationMaps` only when all its occurrences share one body; they then use `IfcMappedItem`. Otherwise each occurrence carries its own geometry and the type has no maps. Extrusion records lower to `IfcExtrudedAreaSolid`; other bodies are written from the baked mesh as `IfcTriangulatedFaceSet` | same; meshes as `IfcFacetedBrep` |
| Values | `IfcxParam_Values` (provisional), IFC measure types, converted to project units; new files get an SI `IfcUnitAssignment` (metre, square metre, cubic metre, radian) | same |
| Materials | `IfcRelAssociatesMaterial`: `IfcMaterialConstituentSet` for windows and doors, `IfcMaterialLayerSetUsage`, `IfcMaterialProfileSetUsage` ([0021](0021-materials-and-layer-sets.md)) | `IfcMaterialList` for windows and doors; layer set usage; profile sets become one `IfcMaterial` (loss) |
| Openings | Host from its uncut `BodyBase`; `IfcOpeningElement` placed relative to the host, not spatially contained; `IfcRelVoidsElement`, `IfcRelFillsElement` | same |
| Ports | `IfcDistributionPort` (`FlowDirection`, `PredefinedType`, `SystemType`) via `IfcRelNests` on type and occurrence | Occurrence ports via `IfcRelConnectsPortToElement`, `FlowDirection` only; type ports are lost |
| Generated children | Aggregated with `IfcRelAggregates`; GlobalId = IFC-compressed child path ([0012](0012-bounded-iteration-and-generated-identity.md)) | same |
| Stale state | A `Stale` property in `IfcxParam_Values` ([0008](0008-always-baked-geometry.md)) | same |
| Representations | Subcontexts per `targetView` ([0022](0022-2d-symbols-and-representations.md)) | no `Clearance` identifier: dropped, loss stated |

**Library reference**, on the type through `IfcRelAssociatesLibrary`. Attribute names
differ by schema (checked against the EXPRESS in `packages/codegen/schemas`):

| Value | IFC4 / IFC4.3 `IfcLibraryReference` | IFC2x3 `IfcLibraryReference` |
|---|---|---|
| Index or definition URI | `Location` (`IfcURIReference`) | `Location` (`IfcLabel`) |
| `id@version` | `Identification` (`IfcIdentifier`) | `ItemReference` (`IfcIdentifier`) |
| Definition label | `Name` (`IfcLabel`) | `Name` (`IfcLabel`) |
| Document digest | `Description` (`IfcText`) | no `Description`: `DefinitionDigest` in `IfcxParam_Values` |

**Hosts without `BodyBase`.** A plain host that was cut before any `BodyBase` existed is
exported with its cut body and its openings; the receiver may cut again. The exporter
reports that loss per host.

The adapter is a new module in `packages/create` on `IfcCreator`, with its additions in
sibling emit modules ([plan](../plan.md#modules)).

### Consequences

* Good, because IFC readers get correct geometry, typed types, materials and readable
  parameters, and validators accept the property set name.
* Good, because hosts keep correct gross and net quantities.
* Bad, because formulas and tables do not travel in IFC; the definition is fetched by
  reference.
* Bad, because occurrences of one type with different bodies lose mapped geometry.
* Bad, because `IfcCreator` needs triangulated bodies, type products, maps, mapped items,
  library references, mirrored placements and keyed GlobalIds first (M1d).

## Amendments

Round 1 ([hillclimb](../hillclimb.md), R1-28): `Pset_IfcxParam` renamed to
`IfcxParam_Values` and the definition moved to `IfcRelAssociatesLibrary` (R1-STD-2);
specific type entities, `PredefinedType`, port nesting, IFC4.3, measure types, UUIDv5
GlobalIds and authored type nodes (R1-STD-5); `IfcRelFillsElement` (R1-STD-4); materials
(R1-PRAC-2); stale state carried into the export (R1-SEC-5); host module named
(R1-ARCH-10).

Round 2 (R2-7, R2-9, R2-10): maps only when all occurrences share one body (R2-STD-4);
uncut `BodyBase` export with opening placement rules (R2-STD-5); per-schema library
reference table (R2-STD-6); project units and SI unit assignment (R2-STD-7); mandatory and
governing type attributes, constituent sets (R2-STD-9); IFC2x3 port loss (R2-STD-16);
IFC2x3 moved to M5; adapter sized L in M1d (R2-DEL-6).
