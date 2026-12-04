---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFC2x3/IFC4/IFC4.3 export: specific types, mapped items, parameters, library reference

**Release:** v1.0 for IFC4 and IFC4.3 (M1d). Openings and hosts from v1.1; IFC2x3 ships in
M5, after v1.0.

**Awaiting owner ratification:** review added per-schema library references, classification
export and the baked-only rule for hosts without a known uncut base.

## Context and Problem Statement

Most of the industry reads IFC2x3 and IFC4, and IFC4.3 (ISO 16739-1:2024) is current. Authoring
tools today export parametric content as flat geometry and properties, losing intent
([01](../research/01-revit-families.md)). IFC reserves the `Pset_` prefix for buildingSMART.
Typed occurrences must use their type's representation maps when the type has any. IFC
openings are implicit booleans the receiver performs, so a host must be exported uncut.

## Considered Options

* Types, representation maps, a parameter property set and a library reference
* Flat geometry only
* Embed the full definition in the IFC file

## Decision Outcome

Chosen option: "types, maps, parameters and reference". Per-schema rules:

| Concept | IFC4 / IFC4.3 | IFC2x3 |
|---|---|---|
| Type | Specific `*Type` (`IfcSanitaryTerminalType`, `IfcWindowType`, ...), one per IFCX type node, attributes from the definition's `ifc.type` block, `ParameterTakesPrecedence` = FALSE | `IfcWindowStyle`, `IfcDoorStyle`, other `*Type` |
| Geometry | Type `RepresentationMaps` only when all occurrences share one body, used through `IfcMappedItem`; otherwise geometry per occurrence. Extrusions lower to `IfcExtrudedAreaSolid`, other bodies to `IfcTriangulatedFaceSet` | meshes as `IfcFacetedBrep` |
| Values | `IfcxParam_Values` (provisional name), IFC measure types, project units; new files get an SI `IfcUnitAssignment` | same |
| Catalog fields | `Manufacturer`, `ArticleNumber`, `GTIN` and `DefinitionURI` in `IfcxParam_Values` from `ifclite::param::catalog` | same |
| Classification | `ifclite::param::classification` entries as `IfcClassificationReference` via `IfcRelAssociatesClassification` | same |
| Materials | `IfcRelAssociatesMaterial`, constituent, layer and profile sets ([0015](0015-materials-and-layer-sets.md)) | `IfcMaterialList`; profile sets lost |
| Openings (v1.1) | Host from its uncut `BodyBase`; `IfcOpeningElement`, `IfcRelVoidsElement`, `IfcRelFillsElement` | same |
| Ports | `IfcDistributionPort` via `IfcRelNests` on type and occurrence | occurrence ports only |
| Generated children | `IfcRelAggregates`; GlobalId = compressed child path ([0010](0010-composition-iteration-and-generated-identity.md)) | same |
| Representations | Subcontexts per `targetView` ([0016](0016-2d-symbols-and-representations.md)); `Clearance` envelopes kept | no `Clearance` identifier: dropped, loss reported |

**Library reference** on the type through `IfcRelAssociatesLibrary`, names checked against
the EXPRESS files in `packages/codegen/schemas`: `Location` holds the definition URI,
`Identification` (IFC2x3 `ItemReference`) holds `id@version`, `Name` the label, and
`Description` the document digest (IFC2x3 has none: `DefinitionDigest` goes in
`IfcxParam_Values`).

Catalog fields are mandatory in the format and conformant exporters keep them. Nothing
prevents a third party from stripping them from an exported file.

**Before export.** Baked geometry passes `checkBakedNodes`
([0006](0006-always-baked-geometry.md)); a mismatch is withheld. A cut pending host is
refused until rebaked. A host with `baseKnown: false` is exported baked-only: its stored
`Body`, no `IfcOpeningElement`, fillings without `IfcRelFillsElement`, and the loss reported
per host ([spec sketch](../spec-sketch.md#hosts-and-cutting)).

**M1d specification items.** Exporting a baked-only instance, one whose definition is
unavailable, needs written rules for type attributes, placements, identifiers and
representation maps. M1d writes them before the adapter. M1d's exit and the export outcome
share one acceptance bar, set in the
[implementation plan](../implementation.md#export-acceptance-bar).

The adapter will be a new module in `packages/create` on `IfcCreator`.

### Consequences

* Good, because IFC readers get geometry, specific types, materials, classification,
  readable parameters and manufacturer attribution.
* Bad, because formulas and tables do not travel in IFC; the definition is fetched by
  reference.
* Bad, because occurrences of one type with different bodies lose mapped geometry.
* Bad, because `IfcCreator` first needs triangulated bodies, type products, maps, mapped
  items, library references, mirrored placements and keyed GlobalIds (M1d).
