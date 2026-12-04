---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFC4/IFC4.3 export (IFC2x3 later): specific types, mapped items, parameters, library reference

**Release:** v1.0 for IFC4 and IFC4.3 (M1d). Openings and hosts from v1.1; IFC2x3 ships in
M5, after v1.0.


## Context and Problem Statement

We target IFC4 and IFC4.3 (ISO 16739-1:2024) first, with IFC2x3 considered later. Typical
vendor exports retain evaluated geometry and properties but not portable formulas
([01](../research/01-revit-families.md)). IFC reserves the `Pset_` prefix for buildingSMART.
Typed occurrences must use their type's representation maps when the type has any. With
`IfcRelVoidsElement`, the exporter writes the known uncut host body; whether target
applications apply the relationship must be tested. The planned export is checked against
the EN 17549-2 subset that ISO 16757-5 uses
([research 08](../research/08-iso-16757-vdi-3805.md)).

## Considered Options

* Types, representation maps, a parameter property set and a library reference
* Flat geometry only
* Embed the full definition in the IFC file

## Decision Outcome

Chosen option: "types, maps, parameters and reference". Per-schema rules:

| Concept | IFC4 / IFC4.3 | IFC2x3 |
|---|---|---|
| Type | Specific `*Type` (`IfcSanitaryTerminalType`, `IfcWindowType`, ...), one per IFCX type node, attributes from the definition's `ifc.type` block. `ifc.type` and `ifc.occurrence` may set only attributes on a closed per-class allowlist (identity, placement, representation and relationship attributes never) and enum values from the schema enumeration; anything else is a load error. On `IfcWindowType` and `IfcDoorType`, `ParameterTakesPrecedence` = FALSE, since geometry comes from the representation maps, not lining and panel properties | `IfcWindowStyle`, `IfcDoorStyle`, other `*Type` |
| Geometry | Type `RepresentationMaps` only when all occurrences share one body, used through `IfcMappedItem`; otherwise geometry per occurrence. Extrusions lower to `IfcExtrudedAreaSolid`, other bodies to `IfcTriangulatedFaceSet` | meshes as `IfcFacetedBrep` |
| Values | `IfcxParam_Values` (provisional name), IFC measure types, project units; new files get an SI `IfcUnitAssignment` | same |
| Catalog fields | Every field of `ifclite::param::catalog` except the package pin, in `IfcxParam_Values`: `Manufacturer`, `DefinitionURI` (from `uri`), `ArticleNumber`, `GTIN`, `GLN`, `Status`, `Successor`, `ValidFrom`, `ValidTo`, `CatalogText` and `Disclaimer` (provisional names) | same |
| Classification | `ifclite::param::classification` entries as `IfcClassificationReference` via `IfcRelAssociatesClassification` | same |
| Materials | `IfcRelAssociatesMaterial`, constituent, layer and profile sets ([0015](0015-materials-and-layer-sets.md)) | `IfcMaterialList`; profile sets lost |
| Openings (v1.1) | Host from its uncut `BodyBase`; `IfcOpeningElement`, `IfcRelVoidsElement`, `IfcRelFillsElement` | same |
| Ports | `IfcDistributionPort` via `IfcRelNests`: on the type only when every occurrence of that type has the same evaluated ports, otherwise on each occurrence | occurrence ports only |
| Generated children | `IfcRelAggregates`; GlobalId = compressed child path ([0010](0010-composition-iteration-and-generated-identity.md)) | same |
| Representations | Subcontexts per `targetView` ([0016](0016-2d-symbols-and-representations.md)); `Clearance` envelopes kept | the proposed profile drops `Clearance` and reports the loss |

**Library reference** on the type through `IfcRelAssociatesLibrary`. Attribute names
are those of `IfcLibraryReference` and its supertype `IfcExternalReference` in the
published EXPRESS schemas IFC2X3 TC1, IFC4 ADD2 TC1 and IFC4X3 ADD2; that does not establish exchange semantics or import behaviour. `Location` holds the definition URI,
`Identification` (IFC2x3 `ItemReference`) holds `id@version`, `Name` the label, and
`Description` the document digest (IFC2x3 has none: `DefinitionDigest` goes in
`IfcxParam_Values`).

Strings are data: the exporter never reads a string from a definition, package or layer as
STEP syntax and encodes it per ISO 10303-21
([carrier](../spec-sketch.md#ifcx-carrier)). Conformant exporters keep every catalog field
through the mapping above. Nothing prevents
a third party from stripping them from an exported file.

**Before export.** The exporter must check baked nodes against their digests
([0006](0006-always-baked-geometry.md)) and withhold a mismatch. A cut pending host is
refused until rebaked. A host with `baseKnown: false` is exported baked-only: its stored
`Body`, no `IfcOpeningElement`, fillings without `IfcRelFillsElement`, and the loss reported
per host ([spec sketch](../spec-sketch.md#hosts-and-cutting)).

**M1d specification items.** Exporting a baked-only instance, one whose definition is
unavailable, needs written rules for type attributes, placements, identifiers and
representation maps. M1d writes them before the adapter.

### Export acceptance

An exporter conforms when its IFC4 and IFC4.3 exports of every suite case, with an evaluator
and from baked data alone, pass the buildingSMART validation service with no errors and an
IDS published with the suite. The IDS checks the specific type, `IfcxParam_Values`, catalog
fields, classification and library reference. Opening in named authoring tools is a demo in
the [evidence gate](../proposal.md#evidence-gate), not a conformance criterion.

ifc-lite's adapter plan is in the [implementation plan](../implementation.md#ifc-export-adapter).

### Consequences

* IFC readers get geometry, specific types, materials, classification,
  readable parameters and manufacturer attribution.
* Formulas and tables do not travel in IFC; the definition is fetched by
  reference.
* Occurrences of one type with different bodies lose mapped geometry.
* An exporter needs triangulated bodies, type products, maps, mapped items,
  library references, mirrored placements and keyed GlobalIds.
