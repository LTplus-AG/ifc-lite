# IFC4 and IFC4.3 export mapping

This page proposes the mapping a baked-only exporter, one that does not evaluate definitions,
would apply when it writes an ifcx-param file as IFC4 ADD2 TC1 or IFC4.3 ADD2.
The decision and its reasons are in [ADR 0012](adr/0012-ifc4-export.md); the
carrier keys are in the [spec sketch](spec-sketch.md#ifcx-carrier). The main tables cover v1.0.
Rows needed only for hosted openings are in [Hosted openings](#hosted-openings-v11-direction).

**What was run.** A script that follows the rows on this page exported the
[catalog example](examples/catalog-products.ifcx) as IFC4 and as IFC4X3_ADD2: three type nodes,
four occurrences, their values and catalog sets, ports, materials, classification, library
references, `Body` and `Clearance` maps with shape aspects, project, units, contexts, site,
building and storey. Each file has 82 rooted entities. `ifcopenshell.validate` with
`express_rules=True` (IfcOpenShell 0.8.2) reported 0 issues for both. The script wrote real
numbers in the form the Reals row asks for. The run does not cover mirrored occurrences,
occurrences without a map, constituent sets, generated children, a file without a storey,
`IfcSite` or `IfcBuilding` nodes, strings over 255 characters or `{uri}` material defaults. The
[casement example](examples/casement-in-wall.ifcx) was not exported. The buildingSMART validation
service was not run. Neither the script nor its output is published, and the run is not an
outside review ([what was run](review-log.md)).

Status: settled: another document in this folder states the rule; draft: proposed here. "Type
node", "occurrence" and "instance" are as in the [glossary](spec-sketch.md#glossary). An *export error* belongs to this mapping
only and is not one of the sketch's [error kinds](spec-sketch.md#error-kinds): the exporter
writes nothing for the entity or occurrence named and reports it.

## Identity

| Entity | GlobalId | Status |
|---|---|---|
| Any entity written from an IFCX node (project, spatial node, type, occurrence, generated child) | the node path's 128 bits in IFC base-64 | settled for generated children ([sketch](spec-sketch.md#generated-identity)); draft for other nodes |
| Any rooted entity with no IFCX node | role GlobalId: UUIDv5(identity namespace, `"<anchor path>/<role>"`) over UTF-8, in IFC base-64, with anchor and role from the table below | draft |
| Two exports of one file, IFC4 or IFC4.3 | identical GlobalIds; baked-only against evaluating in [Evaluating exporters](#evaluating-exporters) | settled for two exports by one exporter ([plan](implementation.md#export-acceptance-bar)); across schemas and exporters draft |

Every role starts with `#`, which no op id or repeat key contains, so a role preimage never equals
a generated child's. The role list is closed; an exporter that needs another entity waits for a
row here.

| Anchor | Role | Entity |
|---|---|---|
| project node | `#site`, `#building`, `#storey` | synthesized `IfcSite`, `IfcBuilding`, `IfcBuildingStorey` |
| project node | `#site/aggregates`, `#building/aggregates` | `IfcRelAggregates` from a synthesized site or building |
| project node | `#storey/contains` | `IfcRelContainedInSpatialStructure` of a synthesized storey |
| project node | `#declares` | `IfcRelDeclares` project to every type |
| project or spatial node | `#aggregates` | `IfcRelAggregates` to its spatial children, written or synthesized |
| storey node | `#contains` | `IfcRelContainedInSpatialStructure` |
| instance | `#aggregates` | `IfcRelAggregates` to its generated children |
| type node | `#definesByType` | `IfcRelDefinesByType` |
| type node or instance | `#pset/<set name>` | `IfcxParam_Values` or `IfcxParam_Catalog` |
| instance | `#definesByProperties` | `IfcRelDefinesByProperties` for its values set |
| type node or instance | `#port/<port id>`, `#port/<port id>/pset`, `#port/<port id>/definesByProperties`, `#nestsPorts` | `IfcDistributionPort`, its `IfcxParam_Port` set and relationship, `IfcRelNests` |
| type node or instance | `#material` | `IfcRelAssociatesMaterial` |
| type node | `#classification/<n>` (`n` the entry's index, from 0) | `IfcRelAssociatesClassification` |
| type node, or instance with its own `ifclite::param::ref` | `#library` | `IfcRelAssociatesLibrary` |

## File, project and spatial structure

| Item | Rule | Status |
|---|---|---|
| Header | `FILE_SCHEMA(('IFC4'))` or `(('IFC4X3_ADD2'))`; `FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1')` for IFC4 and `FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1')` for IFC4.3, for files without openings; the view names are not yet checked against the published view definitions; `FILE_NAME` name `<header id>.ifc` and time stamp the IFCX header `timestamp`; the other `FILE_NAME` fields are the exporter's | draft |
| `IfcOwnerHistory` | `$` on every rooted entity (optional in both schemas) | draft |
| Units | SI `IfcUnitAssignment`: metre, radian, square metre, cubic metre, plus kilogram `(MASSUNIT, .KILO., .GRAM.)`, watt or kelvin when a property of that measure is written | settled for SI ([ADR 0012](adr/0012-ifc4-export.md)); unit set draft |
| Contexts | one `IfcGeometricRepresentationContext` (`Model`, dimension 3, precision 1e-5, world origin); one subcontext per identifier and view, `ContextIdentifier` the identifier, `TargetView` the baked name's `@<view>` or `MODEL_VIEW` | draft |
| Project | `IfcProject` from the node with class `IfcProject`; `Name` the IFCX header `id` | draft |
| Spatial nodes | a node of class `IfcSite`, `IfcBuilding` or `IfcBuildingStorey` that is a child of the project or of a written spatial node is written, `Name` its child name; each project or spatial node aggregates its spatial children | draft |
| Missing levels | of project, site, building and storey, only the levels missing above a written spatial node are synthesized, with role GlobalIds, `Name` `$`, identity placements, `CompositionType` `ELEMENT`; each written or synthesized building without a storey gets one (role `#storey`, anchored on the building), which contains the elements with no element parent whose nearest spatial ancestor is that building; such elements under a site or the project go to the first building's storey | draft |
| Spatial placement | a written spatial node is placed from its `usd::xformop` like an element; a storey's `Elevation` is the z of that translation, `$` without one | draft |
| Types | `IfcRelDeclares` from the project to every exported type | draft |
| Strings | NFC, then ISO 10303-21 encoding (`''`, `\\`, `\X2\`, `\X4\`); never read as STEP syntax | settled ([sketch](spec-sketch.md#trust-and-strings)) |
| String length | counted in code points after NFC, before encoding; a property value over 255 is `IfcText` whatever type its row names; an entity attribute string over 255 is an export error for that entity | draft |
| Reals | the shortest digits that read back as the same binary64, always with a `.` and an upper-case `E` exponent (`0.`, `0.45`, `1.E-05`) | draft |

## Types and occurrences

| Item | Rule | Status |
|---|---|---|
| Type entity | the specific `*Type` of the type node's `bsi::ifc::class` (`IfcSanitaryTerminal` gives `IfcSanitaryTerminalType`); IFC2x3 rules in ADR 0012 | settled |
| Type `Name` | `bsi::ifc::prop::TypeName`, else `ifclite::param::row`, else the definition id | draft |
| Type `Tag` | catalog `articleNumber`, else `$` | draft |
| Type attributes | only from `ifclite::param::ifc` `type`; an attribute the target entity lacks is skipped and reported; a mandatory enumeration attribute the key lacks is `NOTDEFINED` (read from the target schema: for example `PredefinedType` on most types, `PartitioningType` on `IfcWindowType`, `OperationType` on `IfcDoorType`); the allowlist is [Annex C item 7](spec-sketch.md#annex-c-open-items) | settled for the key as the only source ([sketch](spec-sketch.md#properties-and-ifc-attributes)); the rest draft |
| Type attribute defaults | on `IfcWindowType` and `IfcDoorType`, `ParameterTakesPrecedence` FALSE when the key lacks it | draft |
| Type property sets | through `HasPropertySets` on the type | draft |
| Occurrence entity | the occurrence's `bsi::ifc::class`, linked by `IfcRelDefinesByType`; a child of a storey is contained in it; an occurrence with no storey ancestor in a file that has storeys is written uncontained and reported | draft |
| Occurrence `Name` | its child name in the parent's `children` | draft |
| Occurrence attributes | only from `ifclite::param::ifc` `occurrence`; `PredefinedType` `$` when absent | settled for the key as the only source ([sketch](spec-sketch.md#properties-and-ifc-attributes)); `$` draft |
| Generated child | a child of an instance whose name, with `~` read as `/`, is a key of the parent's `derived.dependencies.uses`, or is the id of an `element` op of the parent's pinned definition with any `:<key>` suffix | draft |
| Generated children | `IfcRelAggregates` from the parent element; never contained | draft |

## Values and properties

| Item | Rule | Status |
|---|---|---|
| Values set | `IfcxParam_Values` (provisional name). A type node's set holds every type-scoped input after defaults; an instance's set holds every instance-scoped input after defaults and, for an instance with no type node such as a generated child, every input after defaults. A node gets the set when it holds any exported key or the set is not empty: through `HasPropertySets` on a type, `IfcRelDefinesByProperties` on an instance | settled for the name ([ADR 0012](adr/0012-ifc4-export.md)); the rest draft |
| Inputs after defaults | the stored value key, else the input's default from the pinned definition (embedded or cached); a `{q, u}` default in SI by [lowering](spec-sketch.md#lowering) rules 1 and 2 (exact decimal rounded once; `deg` through the fixed factor); an unset input without a default is omitted | draft |
| Property names | the input id | draft |
| Unresolved definition | the stored value keys only, typed from the JSON value alone since the inline schema is not trusted (number `IfcReal`, boolean `IfcBoolean`, string `IfcLabel`, any other value omitted), and the loss reported | draft |
| `properties` outputs, property cells, publisher keys | into the values set of the node that holds the key, named by the key's last segment (`bsi::ifc::prop::Width` gives `Width`, `org.example::prop::NominalDiameter` gives `NominalDiameter`); `bsi::ifc::prop::TypeName` is not repeated | draft |
| Their measure types | a property cell takes its column `type`; a `properties` output takes its expression's type in the pinned definition; both through the value-type table below; a key no pinned definition types is typed from the JSON value as for an unresolved definition | draft |
| Name clash | two properties with one name in one set is an export error | draft |

| Value type | IFC4 ADD2 TC1 | IFC4.3 ADD2 | Status |
|---|---|---|---|
| `length` | `IfcLengthMeasure` | same | settled (measure types, ADR 0012) |
| `angle` | `IfcPlaneAngleMeasure`, radians | same | settled |
| `area`, `volume`, `mass` | `IfcAreaMeasure`, `IfcVolumeMeasure`, `IfcMassMeasure` | same | draft |
| `power`, `temperatureDifference` | `IfcPowerMeasure`, `IfcThermodynamicTemperatureMeasure` (kelvin); a reader sees an absolute temperature, since neither schema has a difference measure | same | draft |
| `integer`, `boolean` | `IfcInteger`, `IfcBoolean` | same | draft |
| `string` | `IfcLabel`; `IfcText` over 255 code points | same | draft |
| `{"enum"}` | `IfcLabel` holding the member id | same | draft |
| `material` | `IfcPropertyReferenceValue` to the material node's `IfcMaterial`; a `{uri}` default with no material node is omitted and reported | same | draft |
| slot | `IfcLabel` holding `<id>@<version>` of the slot value | same | draft |

## Catalog fields

All in `IfcxParam_Catalog` (provisional name) on the type, through `HasPropertySets`, so a catalog
field never clashes with an input or property. Names and IFC types are draft.
`IfcURIReference` is not usable as a property value in IFC4 ADD2 TC1, so URIs are `IfcLabel`
there.

| Field | Property | IFC4 ADD2 TC1 | IFC4.3 ADD2 |
|---|---|---|---|
| `manufacturer` | `Manufacturer` | `IfcLabel` | `IfcLabel` |
| `uri` | `DefinitionURI` | `IfcLabel` | `IfcURIReference` |
| `articleNumber`, `gtin`, `gln` | `ArticleNumber`, `GTIN`, `GLN` | `IfcIdentifier` | `IfcIdentifier` |
| `status` | `Status`, the role value | `IfcLabel` | `IfcLabel` |
| `successor` | `Successor`, the successor as stored: a row id, or `<package id>#<row id>` | `IfcLabel` | `IfcLabel` |
| `validFrom`, `validTo` | `ValidFrom`, `ValidTo` | `IfcDate` | `IfcDate` |
| `text`, `disclaimer` | `CatalogText`, `Disclaimer` | localised text, below | same |
| `package`, `digest` | not exported: together they are the package pin | n/a | n/a |
| `ifclite::param::row` | not exported, except as type `Name` | n/a | n/a |

Localised text is one `IfcPropertyTableValue`: `DefiningValues` the BCP 47 tags as `IfcLabel`,
sorted, `DefinedValues` the texts as `IfcText` (draft).

## Placement and geometry

| Item | Rule | Status |
|---|---|---|
| Matrix | `usd::xformop` `transform` is row-vector: rows 0 to 2 are the images of x, y, z, row 3 the translation | draft |
| Placement | `IfcLocalPlacement` relative to the placement of the parent node's entity (spatial node or parent element), since `usd::xformop` is parent-relative; a synthesized storey does not change this; an element whose parent is the project has `PlacementRelTo` `$`; a hosted occurrence as in [Hosted openings](#hosted-openings-v11-direction); `Location` row 3, `RefDirection` row 0, `Axis` row 0 × row 1 | draft |
| Non-rigid | rows 0 to 2 not orthonormal within 1e-9: export error for that occurrence | draft |
| Mirrored | determinant −1: placement as above, no map (see Maps), points written with z negated and each triangle's index order reversed | draft |
| Digest check | each baked node checked before export; a failure withholds that geometry and is reported | settled ([ADR 0012](adr/0012-ifc4-export.md)) |
| Body | each baked child an `IfcTriangulatedFaceSet` (indices + 1, `Closed` `$`, no normals); split parts (`Body.<part>`) are items of one representation, sorted by child name | settled for the face set; the rest draft |
| Representation type | `Tessellation` for a representation of face sets (on a map, or on an occurrence without one); `MappedRepresentation` for an occurrence representation that holds an `IfcMappedItem` | draft |
| Maps | decided once per type for all identifiers: when every occurrence of the type uses the same baked node paths for every identifier and none is mirrored, one `IfcRepresentationMap` per identifier and view on the type, `MappingOrigin` the object origin, used through `IfcMappedItem` with an identity operator; otherwise every identifier per occurrence | settled for the criterion ([ADR 0012](adr/0012-ifc4-export.md)); the rest draft |
| Clearance | one `Clearance` representation with one closed face set per envelope (`Closed` `.T.`); per envelope an `IfcShapeAspect` with its own `IfcShapeRepresentation` (`Clearance`, `Tessellation`, that one face set), `Name` the envelope id, `Description` its kind from the pinned definition (else `$`), `ProductDefinitional` FALSE, `PartOfProductDefinitionShape` the map or the occurrence shape | draft |
| Body parts | an `IfcShapeAspect` per `Body.<part>`: open, no rule yet | draft |
| Clearance in IFC2x3 | dropped and reported | settled |

## Ports

| Item | Rule | Status |
|---|---|---|
| Entity | `IfcDistributionPort` nested by `IfcRelNests`, `RelatedObjects` ordered by port id; `Name` the port id; `PredefinedType` `domain`, `FlowDirection` `flow`, `SystemType` `system` or `$` | settled for the attributes ([sketch](spec-sketch.md#ports)); order and `$` draft |
| Source | the derived record's evaluated ports, object frame, SI | settled |
| On the type | when every occurrence of the type has the same evaluated ports and none is mirrored; `PlacementRelTo` `$`, frame in the object frame (the map origin) | settled for the same-ports condition ([sketch](spec-sketch.md#ifcx-carrier)); the mirrored exclusion and the rest draft |
| On each instance | always, so instances can be connected; `PlacementRelTo` the instance placement | draft |
| Type ports to instance ports | linking them (for example through `IfcRelDefinesByObject`): open, not specified | draft |
| Placement | `Location` frame `origin`, `Axis` frame `axis`, `RefDirection` frame `refDirection`; z negated on a mirrored occurrence | draft |
| `IfcxParam_Port` | per port with any of these fields: `Code` `IfcIdentifier`; `ConnectionTypes` `IfcPropertyListValue` of `IfcLabel` (IFC4) or `IfcURIReference` (IFC4.3); `NominalSize` `IfcLabel`; `Size` `IfcPositiveLengthMeasure` | draft |

## Materials, classification, library reference

| Item | Rule | Status |
|---|---|---|
| Material | one `IfcMaterial` per material node, `Name` its `bsi::ifc::material` `code`; its `uri` as an `IfcLibraryReference` (`Location` the URI, `Identification` the code) through `IfcExternalReferenceRelationship` | draft |
| Material source | the material nodes the `Body` baked children inherit, else the node's own `material` edge: one gives `IfcMaterial`, several an `IfcMaterialConstituentSet` with constituent `Name` the part name | draft |
| Material target | `IfcRelAssociatesMaterial` on the type when every occurrence has the same materials, otherwise on each occurrence; a generated child gets its own | settled for the relationship ([ADR 0012](adr/0012-ifc4-export.md)); target draft |
| Classification | per entry: `IfcClassification` (`Name` `system`, `Edition` `version`) shared per system and version; `IfcClassificationReference` (`Identification` `code`, `Location` `uri`) shared per entry; one `IfcRelAssociatesClassification` per type node and entry | settled for the relationship ([ADR 0012](adr/0012-ifc4-export.md)); attributes draft |
| Library reference | `IfcLibraryReference` shared per pin: `Location` the catalog `uri` (for an instance without a type node, the pinned definition's `uri` when resolved, else `$`), `Identification` `id@version`, `Name` `$`, `Description` `ref.digest`; one `IfcRelAssociatesLibrary` per type node, and per instance that has its own `ifclite::param::ref` and no type node | draft |

## Skipped nodes

Nodes with `ifclite::param::definition`, material nodes, baked nodes (written as geometry of
the occurrence that uses them) and nodes without `bsi::ifc::class` are not written as entities.
A node whose class is not a product, spatial element or project is skipped and reported (draft).

## Evaluating exporters

An evaluating exporter may write swept solids, such as `IfcExtrudedAreaSolid`, where a
baked-only exporter writes `IfcTriangulatedFaceSet`; both conform. Between the two exports of
one file, GlobalIds, entity classes, names and attributes, property sets and values,
relationships, placements, ports, representation identifiers and maps are identical; only
representation items and representation types may differ.

## Hosted openings (v1.1, direction)

Hosts and openings are [Part 2](spec-sketch.md#hosts-and-cutting) of the sketch. Every row here is
draft, and none was exported.

| Item | Rule |
|---|---|
| Hosted occurrence | a typed child of an element that is not a generated child; contained in its host's storey; when an opening is written it is placed relative to the host at the occurrence transform and the occurrence relative to the opening with an identity placement (to be confirmed against the schema text); without an opening the occurrence is placed relative to the host; a mirrored hosted occurrence is not covered |
| Roles | on the hosted occurrence: `#opening` (`IfcOpeningElement`), `#voids` (`IfcRelVoidsElement`), `#fills` (`IfcRelFillsElement`); never the `Void` node path, which equal windows share |
| Host with `baseKnown: true` | its `BodyBase` written under identifier `Body`; each filling's `Void` written as the `Body` of its `IfcOpeningElement`; neither `BodyBase` nor `Void` written under its own identifier |
| Host with `baseKnown: false` | its stored `Body`, no `IfcOpeningElement`, fillings without `IfcRelFillsElement`, the loss reported per host ([ADR 0012](adr/0012-ifc4-export.md)) |
| Model view | whether a reference view shows a host voided through `IfcRelVoidsElement` is unconfirmed; until it is, a file with openings declares no model view |
