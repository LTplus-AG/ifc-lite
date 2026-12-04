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

Chosen option: "types, maps, parameters and reference". The IFC4 and IFC4.3 mapping, one rule
per row, is in [export-ifc4.md](../export-ifc4.md). In summary:

| Concept | IFC4 / IFC4.3 | IFC2x3 |
|---|---|---|
| Type | Specific `*Type`, one per IFCX type node, attributes only from `ifcxparam::ifc` ([types](../export-ifc4.md#types-and-occurrences)) | `IfcWindowStyle`, `IfcDoorStyle`, other `*Type` |
| Geometry | Type `RepresentationMaps` only when all occurrences share one body, used through `IfcMappedItem`; otherwise per occurrence. An evaluating exporter may write `IfcExtrudedAreaSolid` where a baked-only one writes `IfcTriangulatedFaceSet` ([geometry](../export-ifc4.md#placement-and-geometry)) | meshes as `IfcFacetedBrep` |
| Values and catalog fields | `IfcxParam_Values` (provisional name), IFC measure types, SI units; catalog fields except the package pin in `IfcxParam_Catalog` (provisional name) ([values](../export-ifc4.md#values-and-properties), [catalog](../export-ifc4.md#catalog-fields)) | same; `DefinitionDigest` in `IfcxParam_Values` |
| Classification, materials, library reference | `IfcRelAssociatesClassification`, `IfcRelAssociatesMaterial`, `IfcRelAssociatesLibrary` on the type ([rules](../export-ifc4.md#materials-classification-library-reference)); layer and profile sets in [0015](0015-materials-and-layer-sets.md) | `IfcMaterialList`; profile sets lost; `ItemReference` for `Identification` |
| Openings (v1.1) | Host from its uncut `BodyBase`; `IfcOpeningElement`, `IfcRelVoidsElement`, `IfcRelFillsElement` ([hosted openings](../export-ifc4.md#hosted-openings-v11-direction)) | same |
| Ports | `IfcDistributionPort` via `IfcRelNests` ([ports](../export-ifc4.md#ports)) | occurrence ports only |
| Identity | node paths and keyed role GlobalIds ([identity](../export-ifc4.md#identity), [0010](0010-composition-iteration-and-generated-identity.md)) | same |
| Representations | Subcontexts per `targetView` ([0016](0016-2d-symbols-and-representations.md)); `Clearance` envelopes kept | the proposed profile drops `Clearance` and reports the loss |

Library reference attribute names are those of `IfcLibraryReference` and its supertype
`IfcExternalReference` in the published EXPRESS schemas IFC2X3 TC1, IFC4 ADD2 TC1 and
IFC4X3 ADD2; that does not establish exchange semantics or import behaviour.

Strings are data: the exporter never reads a string from a definition, package or layer as
STEP syntax ([sketch](../spec-sketch.md#trust-and-strings)). Conformant exporters keep every
catalog field through the mapping. Nothing prevents a third party from stripping them from an
exported file.

**Before export.** The exporter must check baked nodes against their digests
([0006](0006-always-baked-geometry.md)) and withhold a mismatch. A cut pending host is
refused until rebaked. A host with `baseKnown: false`, or one whose hosted occurrence with a `Void` is an export error
([export mapping](../export-ifc4.md#hosted-openings-v11-direction)), is exported baked-only: its stored
`Body`, no `IfcOpeningElement`, fillings without `IfcRelFillsElement`, and the loss reported
per host ([spec sketch](../spec-sketch.md#hosts-and-cutting)).

### Export acceptance

An exporter conforms when its IFC4 and IFC4.3 exports of every suite case, with an evaluator
and from baked data alone, pass the buildingSMART validation service with no errors, an IDS
published with the suite, and the scripted checks below. Opening in named authoring tools is a
demo [before a formal submission](../proposal.md#before-a-formal-submission), not a conformance
criterion.

Not evaluable today: there is no suite, no IDS, no pinned version of the validation rules (an
`ifc-gherkin-rules` commit, with a statement of whether warnings count) and no written
EN 17549-2 subset. All four are M1d items ([plan](../implementation.md#milestones)).

The IDS, one specification set each for `IFC4` and `IFC4X3_ADD2`, checks per suite case: the entity
and `PredefinedType` of every type and occurrence; containment through
`IfcRelContainedInSpatialStructure`; each `IfcxParam_Values` and `IfcxParam_Catalog` property by
name, data type and exact value, required or prohibited per type node; patterns for `GTIN` and `GLN`
and an enumeration for `Status`; classification system, code and URI; material; ports nested through
`IfcRelNests` with their `PredefinedType` and `FlowDirection`.

IDS 1.0 cannot express these, so a script published with the suite checks them: the library
reference tied to its type, GlobalIds against the [identity rules](../export-ifc4.md#identity),
representation maps and mapped items, `Clearance` items and shape aspects, placements and port
placements.

ifc-lite's adapter plan is in the [implementation plan](../implementation.md#ifc-export-adapter).

### Consequences

* IFC readers get geometry, specific types, materials, classification,
  readable parameters and manufacturer attribution.
* Formulas and tables do not travel in IFC; the definition is fetched by
  reference.
* Occurrences of one type with different bodies lose mapped geometry.
* An exporter needs triangulated bodies, type products, maps, mapped items,
  library references, mirrored placements and keyed GlobalIds.
