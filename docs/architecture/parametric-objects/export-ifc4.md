# IFC4 and IFC4.3 export mapping

This page gives the mapping a baked-only exporter, one that does not evaluate definitions, MUST
apply when it writes an ifcx-param file as IFC4 ADD2 TC1 or IFC4.3 ADD2. The decision and its
reasons are in [ADR 0012](adr/0012-ifc4-export.md); the carrier keys are in the
[spec sketch](spec-sketch.md#ifcx-carrier).

**What was run.** One hand-scripted export of the [catalog example](examples/catalog-products.ifcx)
following these rules, as IFC4 only, validated with 0 schema and rule issues in IfcOpenShell 0.8.2
and parsed in ifc-lite. The buildingSMART validation service was not run. That export is not
published in this folder.

Status `settled` means another document in this folder already decided the rule; `draft` means
this page adopts it and it awaits the owner. "Type node" and "occurrence" are as in the
[glossary](spec-sketch.md#glossary).

## Identity

| Entity | GlobalId | Status |
|---|---|---|
| Any entity written from an IFCX node (project, storey, type, occurrence, generated child) | the node path's 128 bits in IFC base-64 | settled for generated children ([sketch](spec-sketch.md#generated-identity)); draft for other nodes |
| Any rooted entity with no IFCX node | role GlobalId: UUIDv5(identity namespace, `"<anchor path>/<role>"`) over UTF-8, in IFC base-64, with anchor and role from the table below | draft |
| Two exports of one file, IFC4 or IFC4.3 | identical GlobalIds; baked-only against evaluating in [Evaluating exporters](#evaluating-exporters) | settled for two exports by one exporter ([plan](implementation.md#export-acceptance-bar)); across schemas and exporters draft |

Every role starts with `#`, which no op id or repeat key contains, so a role preimage never equals
a generated child's. The role list is closed; an exporter that needs another entity waits for a
row here.

| Anchor | Role | Entity |
|---|---|---|
| project node | `#site`, `#building` | synthesized `IfcSite`, `IfcBuilding` |
| project node | `#aggregates`, `#site/aggregates`, `#building/aggregates` | `IfcRelAggregates` project to site, site to building, building to storeys |
| project node | `#declares` | `IfcRelDeclares` project to every type |
| storey node | `#contains` | `IfcRelContainedInSpatialStructure` |
| parent node | `#aggregates` | `IfcRelAggregates` to its generated children |
| type node | `#definesByType` | `IfcRelDefinesByType` |
| type node or occurrence | `#pset/IfcxParam_Values` | the values property set |
| occurrence | `#definesByProperties` | `IfcRelDefinesByProperties` for its values set |
| type node or occurrence | `#port/<port id>`, `#port/<port id>/pset`, `#port/<port id>/definesByProperties`, `#nestsPorts` | `IfcDistributionPort`, its `IfcxParam_Port` set and relationship, `IfcRelNests` |
| type node or occurrence | `#material` | `IfcRelAssociatesMaterial` |
| type node | `#classification/<n>` (`n` the entry's index, from 0) | `IfcRelAssociatesClassification` |
| type node | `#library` | `IfcRelAssociatesLibrary` |

## File, project and spatial structure

| Item | Rule | Status |
|---|---|---|
| Header | `FILE_SCHEMA(('IFC4'))` or `(('IFC4X3_ADD2'))`; `FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1')` for IFC4; `FILE_NAME` name `<header id>.ifc` and time stamp from the IFCX header `timestamp`, so two exports are byte-identical | draft |
| Owner history | `$` on every rooted entity (optional in both schemas) | draft |
| Units | SI `IfcUnitAssignment`: metre, radian, square metre, cubic metre, plus kilogram, watt or kelvin when a property of that measure is written | settled for SI ([ADR 0012](adr/0012-ifc4-export.md)); unit set draft |
| Contexts | one `IfcGeometricRepresentationContext` (`Model`, dimension 3, precision 1e-5, world origin); one subcontext per identifier and view, `ContextIdentifier` the identifier, `TargetView` the baked name's `@<view>` or `MODEL_VIEW` | draft |
| Project | `IfcProject` from the node with class `IfcProject`; `Name` the IFCX header `id` | draft |
| Site and building | when the file has no `IfcSite` or `IfcBuilding` node, an `IfcSite` and an `IfcBuilding` are synthesized with role GlobalIds, `Name` `$`, identity placements, `CompositionType` `ELEMENT` | draft |
| Storeys | `IfcBuildingStorey` per child of the project with that class; `Name` its child name; identity placement relative to the building | draft |
| Types | `IfcRelDeclares` from the project to every exported type | draft |
| Strings | NFC, then ISO 10303-21 encoding (`''`, `\\`, `\X2\`, `\X4\`); never read as STEP syntax | settled ([sketch](spec-sketch.md#trust-and-strings)) |
| Reals | shortest decimal that reads back as the same binary64 | draft |

## Types and occurrences

| Item | Rule | Status |
|---|---|---|
| Type entity | the specific `*Type` of the type node's `bsi::ifc::class` (`IfcSanitaryTerminal` gives `IfcSanitaryTerminalType`); IFC2x3 rules in ADR 0012 | settled |
| Type `Name` | `bsi::ifc::prop::TypeName`, else `ifclite::param::row`, else the definition id | draft |
| Type `Tag` | catalog `articleNumber`, else `$` | draft |
| Type attributes | only from `ifclite::param::ifc` `type`; a mandatory enumeration attribute the key lacks (`PredefinedType`, `PartitioningType`, `OperationType`) is `NOTDEFINED`; the allowlist is [Annex C item 7](spec-sketch.md#annex-c-open-items) | settled ([sketch](spec-sketch.md#properties-and-ifc-attributes)) |
| `IfcWindowType`, `IfcDoorType` | `ParameterTakesPrecedence` FALSE | settled |
| Type property sets | through `HasPropertySets` on the type | draft |
| Occurrence entity | the occurrence's `bsi::ifc::class`, linked by `IfcRelDefinesByType`; a child of a storey is contained in it, a hosted occurrence in its host's storey; an occurrence with no storey ancestor is written uncontained and reported | draft |
| Occurrence `Name` | its child name in the parent's `children` | draft |
| Occurrence attributes | only from `ifclite::param::ifc` `occurrence`; `PredefinedType` `$` when absent | settled |
| Generated children | `IfcRelAggregates` from the parent element | settled ([ADR 0012](adr/0012-ifc4-export.md)) |

## Values and properties

| Item | Rule | Status |
|---|---|---|
| Values set | `IfcxParam_Values` (provisional name) on the type node holds every type-scoped input after defaults; each occurrence with instance-scoped inputs gets its own set through `IfcRelDefinesByProperties` | settled for the name ([ADR 0012](adr/0012-ifc4-export.md)); scope split draft |
| Inputs after defaults | the stored value key, else the input's default from the pinned definition (embedded or cached); an unset input without a default is omitted | draft |
| Property names | the input id | draft |
| Unresolved definition | the stored value keys only, typed from the JSON value alone since the inline schema is not trusted (number `IfcReal`, boolean `IfcBoolean`, string `IfcLabel`, any other value omitted), and the loss reported | draft |
| `properties` outputs, property cells, publisher keys | into the same set on the node that holds the key, named by the key's last segment (`bsi::ifc::prop::Width` gives `Width`, `org.example::prop::NominalDiameter` gives `NominalDiameter`); `bsi::ifc::prop::TypeName` is not repeated | draft |
| Name clash | two properties with one name in one set is an export error | draft |

| Value type | IFC4 ADD2 TC1 | IFC4.3 ADD2 | Status |
|---|---|---|---|
| `length` | `IfcLengthMeasure` | same | settled (measure types, ADR 0012) |
| `angle` | `IfcPlaneAngleMeasure`, radians | same | settled |
| `area`, `volume`, `mass` | `IfcAreaMeasure`, `IfcVolumeMeasure`, `IfcMassMeasure` | same | draft |
| `power`, `temperatureDifference` | `IfcPowerMeasure`, `IfcThermodynamicTemperatureMeasure` (kelvin) | same | draft |
| `integer`, `boolean` | `IfcInteger`, `IfcBoolean` | same | draft |
| `string` | `IfcLabel`; `IfcText` above 255 characters | same | draft |
| `{"enum"}` | `IfcLabel` holding the member id | same | draft |
| `material` | `IfcPropertyReferenceValue` to the `IfcMaterial` | same | draft |
| slot | `IfcLabel` holding `<id>@<version>` of the slot value | same | draft |

## Catalog fields

All in `IfcxParam_Values` on the type, names from [ADR 0012](adr/0012-ifc4-export.md) (settled);
the IFC types are draft. `IfcURIReference` is not usable as a property value in IFC4 ADD2 TC1,
so URIs are `IfcLabel` there.

| Field | Property | IFC4 ADD2 TC1 | IFC4.3 ADD2 |
|---|---|---|---|
| `manufacturer` | `Manufacturer` | `IfcLabel` | `IfcLabel` |
| `uri` | `DefinitionURI` | `IfcLabel` | `IfcURIReference` |
| `articleNumber`, `gtin`, `gln` | `ArticleNumber`, `GTIN`, `GLN` | `IfcIdentifier` | `IfcIdentifier` |
| `status` | `Status`, the role value | `IfcLabel` | `IfcLabel` |
| `successor` | `Successor`, the successor's row id | `IfcLabel` | `IfcLabel` |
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
| Placement | `IfcLocalPlacement` relative to the placement of the parent node's entity (storey, host or parent element), since `usd::xformop` is parent-relative; `Location` row 3, `RefDirection` row 0, `Axis` row 0 × row 1 | draft |
| Non-rigid | rows 0 to 2 not orthonormal within 1e-9: export error for that occurrence | draft |
| Mirrored | determinant −1: placement as above, no map (see Maps), points written with z negated and each triangle's index order reversed. Not exercised by the run | draft |
| Digest check | each baked node checked before export; a failure withholds that geometry and is reported | settled ([ADR 0012](adr/0012-ifc4-export.md)) |
| Body | each baked child `IfcTriangulatedFaceSet` (indices + 1, `Closed` `$`, no normals), representation type `Tessellation`; split parts (`Body.<part>`) are items of one representation, sorted by child name | settled for the face set; rest draft |
| Maps | per identifier and view: one `IfcRepresentationMap` on the type when every occurrence uses the same baked node paths and none is mirrored, `MappingOrigin` the object origin, used through `IfcMappedItem` with an identity operator; otherwise per occurrence | settled for the criterion ([ADR 0012](adr/0012-ifc4-export.md)); origin draft |
| Clearance | one `Clearance` representation with one closed face set per envelope (`Closed` `.T.`), and per envelope an `IfcShapeAspect`, `Name` the envelope id, `Description` its kind from the pinned definition (else `$`), `ProductDefinitional` FALSE, on the map or the occurrence shape | draft |
| Clearance in IFC2x3 | dropped and reported | settled |

## Ports

| Item | Rule | Status |
|---|---|---|
| Entity | `IfcDistributionPort` nested by `IfcRelNests`; `Name` the port id; `PredefinedType` `domain`, `FlowDirection` `flow`, `SystemType` `system` or `$` | settled except `$` (draft) |
| Source | the derived record's evaluated ports, object frame, SI | settled |
| On the type | when every occurrence of the type has the same evaluated ports and none is mirrored; `PlacementRelTo` `$`, frame in the object frame (the map origin) | settled for the condition ([sketch](spec-sketch.md#ifcx-carrier)); rest draft |
| On each occurrence | always, so occurrences can be connected; `PlacementRelTo` the occurrence placement | draft |
| Placement | `Location` frame `origin`, `Axis` frame `axis`, `RefDirection` frame `refDirection`; z negated on a mirrored occurrence | draft |
| `IfcxParam_Port` | per port with any of these fields: `Code` `IfcIdentifier`; `ConnectionTypes` `IfcPropertyListValue` of `IfcLabel` (IFC4) or `IfcURIReference` (IFC4.3); `NominalSize` `IfcLabel`; `Size` `IfcPositiveLengthMeasure` | draft |

## Materials, classification, library reference

| Item | Rule | Status |
|---|---|---|
| Material | `IfcMaterial`, `Name` the material node's `bsi::ifc::material` `code`; its `uri` as an `IfcLibraryReference` (`Location` the URI, `Identification` the code) through `IfcExternalReferenceRelationship` | draft |
| Material source | the material nodes the `Body` baked children inherit: one gives `IfcMaterial`, several an `IfcMaterialConstituentSet` with constituent `Name` the part name | draft |
| Material target | `IfcRelAssociatesMaterial` on the type when every occurrence has the same materials, otherwise on each occurrence | settled for the relationship; target draft |
| Classification | per entry: `IfcClassification` (`Name` `system`, `Edition` `version`) shared per system and version; `IfcClassificationReference` (`Identification` `code`, `Location` `uri`) shared per entry; one `IfcRelAssociatesClassification` per type node and entry | settled for the relationship; attributes draft |
| Library reference | `IfcLibraryReference` shared per pin: `Location` catalog `uri`, `Identification` `id@version`, `Name` `$`, `Description` the document digest; one `IfcRelAssociatesLibrary` per type node | settled except `Name` (draft) |

## Skipped nodes

Nodes with `ifclite::param::definition`, material nodes, baked nodes (written as geometry of
the occurrence that uses them) and nodes without `bsi::ifc::class` are not written as entities.
A node whose class is not a product, spatial element or project is skipped and reported (draft).

## Evaluating exporters

An evaluating exporter may write swept solids, such as `IfcExtrudedAreaSolid`, where a
baked-only exporter writes `IfcTriangulatedFaceSet`; both conform. Between the two exports of
one file, GlobalIds, entity classes, names and attributes, property sets and values,
relationships, placements, ports, representation identifiers and maps MUST be identical; only
representation items and representation types may differ.
