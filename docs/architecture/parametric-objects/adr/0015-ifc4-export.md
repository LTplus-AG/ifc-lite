---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFC2x3/IFC4/IFC4.3 export: specific types, mapped items, parameters, library reference

**Release:** v1.0 for IFC4 and IFC4.3 (M1d). Openings and hosts from v1.1; IFC2x3 ships in
M5, after v1.0.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

Most of the industry reads IFC2x3 and IFC4, and IFC4.3 (ISO 16739-1:2024) is current. Every
authoring tool today exports parametric content as flat geometry and properties, losing
intent ([01](../research/01-revit-families.md)). IFC reserves the `Pset_` prefix for property
sets defined by buildingSMART. Typed occurrences must use their type's representation maps
when the type has any. IFC openings are implicit booleans the receiver performs, so a host
must be exported uncut. Specifiers' schedules carry manufacturer and article number.

## Considered Options

* Types + representation maps + parameter property set + library reference
* Flat geometry only
* Embed the full definition in the IFC file

## Decision Outcome

Chosen option: "types + maps + parameters + reference". Per-schema rules:

| Concept | IFC4 / IFC4.3 | IFC2x3 |
|---|---|---|
| Type | Specific `*Type` (`IfcSanitaryTerminalType`, `IfcPipeFittingType`, `IfcWindowType`, ...), one per authored IFCX type node, attributes from the definition's `ifc.type` block (`PredefinedType`, `PartitioningType` or `OperationType`, `ParameterTakesPrecedence` = FALSE) | `IfcWindowStyle`, `IfcDoorStyle` (`ConstructionType`, `OperationType`, `ParameterTakesPrecedence` = FALSE, `Sizeable`), other `*Type` |
| Occurrence | `ifc.occurrence` attributes (`OverallWidth`, `OverallHeight`) | same |
| Geometry | The type has `RepresentationMaps` only when all its occurrences share one body; they then use `IfcMappedItem`. Otherwise each occurrence carries its own geometry and the type has no maps. Extrusion records lower to `IfcExtrudedAreaSolid`; other bodies are written from the baked mesh as `IfcTriangulatedFaceSet` | same; meshes as `IfcFacetedBrep` |
| Values | `IfcxParam_Values` (provisional), IFC measure types, converted to project units; new files get an SI `IfcUnitAssignment` (metre, square metre, cubic metre, radian) | same |
| Catalog fields | `Manufacturer`, `ArticleNumber` and `DefinitionURI` in `IfcxParam_Values`, from `ifclite::param::catalog`, never dropped | same |
| Materials | `IfcRelAssociatesMaterial`: `IfcMaterialConstituentSet` for windows and doors, `IfcMaterialLayerSetUsage`, `IfcMaterialProfileSetUsage` ([0021](0021-materials-and-layer-sets.md)) | `IfcMaterialList` for windows and doors; layer set usage; profile sets become one `IfcMaterial` (loss) |
| Openings (v1.1) | Host from its uncut `BodyBase`; `IfcOpeningElement` placed relative to the host, not spatially contained; `IfcRelVoidsElement`, `IfcRelFillsElement` | same |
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

**Before export** (v1.1). Baked geometry passes `checkBakedNodes`
([0008](0008-always-baked-geometry.md)); a mismatch is withheld. A cut pending host is
refused until it is rebaked. A host with `baseKnown: false` has no trustworthy uncut base:
it is exported baked-only: its stored `Body` is the body, no `IfcOpeningElement` is written
(IFC requires each one to void an element), and the fillings are exported without
`IfcRelFillsElement`, so the receiver does not cut again. The exporter reports that loss per
host. A mode that needs a real void relation fails for that host
([spec sketch](../spec-sketch.md#hosts-and-cutting)).

The adapter is a new module in `packages/create` on `IfcCreator`, with its additions in
sibling emit modules ([plan](../plan.md#modules)).

### Consequences

* Good, because IFC readers get correct geometry, typed types, materials, readable
  parameters and manufacturer attribution, and validators accept the property set name.
* Good, because hosts keep correct gross and net quantities.
* Bad, because formulas and tables do not travel in IFC; the definition is fetched by
  reference.
* Bad, because occurrences of one type with different bodies lose mapped geometry.
* Bad, because `IfcCreator` needs triangulated bodies, type products, maps, mapped items,
  library references, mirrored placements and keyed GlobalIds first (M1d).

## Amendments

Round 1 (R1-28): `IfcxParam_Values`; `IfcRelAssociatesLibrary`; specific types, ports,
IFC4.3, measure types, UUIDv5 GlobalIds; `IfcRelFillsElement`; materials; stale state.

Round 2 (R2-7, R2-9, R2-10): maps only for shared bodies; uncut `BodyBase` export;
per-schema library reference; project units; type attributes; IFC2x3 losses; IFC2x3 to M5.

Round 3 (R3-1, R3-3, R3-5): release line; catalog fields kept (R3-STR-5); export of a
host without a known base is baked-only instead of cutting twice, and cut pending hosts are
refused (R3-SEC-14, R3-CON-22).
