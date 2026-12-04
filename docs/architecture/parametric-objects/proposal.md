# ifcx-param proposal

Author: Louis Trümpler, maintainer of ifc-lite (an open-source IFC toolkit). The decisions here
are my current position and open to comment. Status: draft for buildingSMART technical readers,
December 2026. Licence for the specification text: to be set before wider circulation. Comments
are welcome through repository issues. Terms are in the [glossary](spec-sketch.md#glossary).

## Problem

A manufacturer that supports Revit, Archicad, AutoCAD and SketchUp maintains one product
four times, because each parametric format works only in its own tool. IFC exports keep the
shape and properties but drop the formulas ([01](research/01-revit-families.md),
[02](research/02-gdl-pythonparts.md), [03](research/03-bricscad-autocad.md)). STEP's
parametric parts are rarely used, because kernels solve constraints differently
([04](research/04-catia-mcad-codecad.md)). IFC's `IfcPropertyDependencyRelationship` has an
`Expression` attribute, but its documentation says the IFC model cannot derive the dependent
value from it ([IFC 4.3 documentation source](https://github.com/buildingSMART/IFC4.3.x-development/blob/master/docs/schemas/resource/IfcPropertyResource/Entities/IfcPropertyDependencyRelationship.md)).
ifcx-param proposes a formula language that is not executable code and that two tools
evaluate to the same numbers.

## Scope and non-goals

Scope: one open, text-based definition format that tools can read, diff, evaluate and
validate, carried in IFCX, covering four kinds of object (catalog products, hosted openings,
layered systems, generative assemblies) in four [releases](README.md#releases). The sketch
gives the most detail for catalog products. Grammar, operation schemas, and several reader
and export rules are still open.

Non-goals: exchanging construction history or constraints between kernels; a constraint
solver in evaluation ([ADR 0002](adr/0002-declarative-core-and-datums.md)); executable code;
confidential definition logic; project-wide design options; exact-CAD maths; telemetry;
parsing or writing proprietary files such as `.rfa` or `.gsm`. The standard defines only an
open host exchange contract ([ADR 0014](adr/0014-importers.md)), so v1.0 gives no native
Revit or Archicad objects.

## The design on one page

Decisions are in the [decision records](adr/README.md), rules in the [spec sketch](spec-sketch.md).

- **Definition.** One JSON document with typed inputs, enums, tables, derived values, checks,
  geometry operations and an interface, checked at load against fixed limits
  ([ADR 0017](adr/0017-resource-limits.md), [lowering](spec-sketch.md#lowering)).
- **Numbers.** IEEE 754 binary64 in a fixed order, aiming at bit-identical results; the pinned
  trigonometry algorithm is not yet chosen ([ADR 0004](adr/0004-numeric-determinism.md)).
- **Geometry.** Operations such as `extrude`, `revolve`, `difference` and nested `use` emit
  procedural records in ifcx-param's own schema, which a kernel meshes
  ([ADR 0005](adr/0005-geometry-ops-emit-procedural-tier.md)).
- **Carrier.** A type node holds a pin to the definition and one IFCX attribute per input, typed
  by a schema generated from the definition ([carrier](spec-sketch.md#ifcx-carrier)).
- **Stored geometry.** The file stores the computed meshes with hashes, so a reader without an
  evaluator displays them and reports them as `unverified`
  ([ADR 0006](adr/0006-always-baked-geometry.md)).
- **Catalogs.** Variant tables and separate data packages hold article rows, with commercial
  columns that do not affect evaluation and no prices
  ([ADR 0007](adr/0007-types-instances-variant-tables-and-parameter-identity.md)).
- **Interface.** Anchors, ports with ETIM port codes, and clearance envelopes; outputs and voids
  from v1.1 ([ADR 0009](adr/0009-object-interface-anchors-ports-voids.md)).
- **Resolution and trust.** References are exact versions plus a digest, and nothing is fetched
  unless local policy allows it ([ADR 0011](adr/0011-versioning-distribution-and-resolution.md)).
- **IFC export (planned).** IFC4 and IFC4.3 with specific types, parameter and catalog property
  sets, classification and a library reference ([ADR 0012](adr/0012-ifc4-export.md),
  [mapping](export-ifc4.md)).

## Relation to existing work

**IFC5 and IFCX.** IFCX, the JSON encoding of IFC5, is alpha. The public
[IFC5-development](https://github.com/buildingSMART/IFC5-development) repository calls its
content preliminary examples, and at commit 1a63082 its alpha vocabulary has no procedural
geometry. Two draft pull requests and one open proposal touch this area: draft
[#93](https://github.com/buildingSMART/IFC5-development/pull/93) sketches 2D window-frame
profiles as supplementary data, without extrusion; draft
[#105](https://github.com/buildingSMART/IFC5-development/pull/105) moves component types to
JSON Schema; open [#130](https://github.com/buildingSMART/IFC5-development/pull/130) proposes
a minimal JSON triangle-mesh tier. Our position: IFCX carries explicit geometry first, and
ifcx-param is an optional secondary schema that carries parametric intent beside it
([ADR 0001](adr/0001-ifcx-extension-namespace.md)).

**bSDD** supplies property definitions; a definition specifies how an input such as
width changes the product. The basin's width cites `https://identifier.buildingsmart.org/uri/etim/etim/10.0/prop/EF004567` ("Width/diameter",
dimension length, unit mm, status Active on 2026-12-04 from
`https://api.bsdd.buildingsmart.org/api/Property/v5?uri=` plus that URI). bSDD dynamic
properties (`IsDynamic`, `DynamicParameterPropertyCodes`) name what a value depends on, and
[bSDD's documentation](https://github.com/buildingSMART/bSDD/blob/master/Documentation/bSDD%20JSON%20import%20model.md)
says "There is no field in bSDD to define the exact equation of the formula in a
machine-interpretable form." A definition supplies that equation for one product.

**IDS** 1.0 targets IFC2X3, IFC4 and IFC4X3_ADD2, not IFC5, so it applies to the planned IFC
export: one IDS file would check the exported entity, classification, `IfcxParam_Values` and
`IfcxParam_Catalog`. It cannot show that a formula was evaluated correctly.

**ISO 23387:2025** ([SS-EN ISO 23387:2025](https://www.sis.se/en/produkter/information-technology-office-machines/applications-of-information-technology/it-applications-in-building-and-construction-industry/ss-en-iso-233872025/))
describes data templates for objects used in the life cycle of assets; an input URI can point at
a property defined through one.

**ETIM MC.** The [ETIM Modelling Classification Guidelines 2.0](https://www.etim-international.com/wp-content/uploads/2026/01/ETIM-Modelling-Class-Guidelines-2.0.pdf)
describe each Modelling Class as a standardised geometric representation with a reference
drawing that links dimensions to features, connection types and port codes, coordinate axes
and origin, and clearance spaces. They hold values, not a rule that builds the shape; a
definition supplies the rule. The examples' port codes and sizes are our reading, not checked
against a manufacturer feed. No ETIM body has committed to this work.

## ISO 16757 and VDI 3805

ISO 16757 already standardises most of the domain model for building-services catalogues:
inputs, article tables, ports and space types. It is used mainly as its German predecessor
VDI 3805, whose site lists 22 software vendors with an interface ([vdi3805.eu](https://www.vdi3805.eu/vdi-3805/software-anbieter),
[research 08](research/08-iso-16757-vdi-3805.md)). ISO 16757-5:2025 carries the catalogue in
IFC, and its public table of contents lists a clause 8 on "JavaScript (ECMA script) functions"
([public sample](https://cdn.standards.iteh.ai/samples/iso/iso-16757-5-2025/b433235064b944158f4dfcdb816e438b/iso-16757-5-2025.pdf)).
A revision of part 1, ISO/AWI 16757-1, started on 2026-04-23 in ISO/TC 59/SC 13/WG 11
([DIN project page](https://www.din.de/en/getting-involved/standards-committees/nabau/projects/wdc-proj:din21:402225415)).
ifcx-param differs in evaluation without executable code, carriage in IFCX with stored
geometry, and a planned open conformance suite. The table uses public previews and papers only:

| Feature | ifcx-param today | ISO 16757 / VDI 3805 |
|---|---|---|
| Typed, unit-aware inputs | Specified | Yes, dictionary properties with IFC units |
| Variant tables with article rows | Specified, in the examples | Yes |
| Evaluation without executable code | Specified; no evaluator yet | No: JavaScript functions (Part 5), script functions (VDI 3805) |
| Geometry operations | v1.0 ops sketched; record schema open | Partly: CSG primitives, booleans, 22 building-services primitives; general sweep unverified |
| Stored mesh beside the parameters | In the examples | Not evidenced |
| Typed ports | Specified, in the examples | Yes: media, fastening, control |
| Clearance envelopes | Specified, in the examples | Yes, five space types |
| Carrier | IFCX alpha, in the examples | IFC via the EN 17549-2 subset, not IFCX or JSON |
| IFC4 types and property sets | Mapping proposed; one scripted export | Partly: proxy types in a project library |
| Public conformance suite, open implementation | Planned; example scripts only | None found |

ISO 16757-2 names five space types
([public sample](https://cdn.standards.iteh.ai/samples/62080/b0a642c4da6d44a6b634ee6ccc422d4c/ISO-16757-2-2016.pdf)): overall, minimum operation, access, placement and
transportation, installation. Proposed mapping: envelope `installation` to installation,
`functional` to minimum operation, `operation` and `maintenance` to access; placement and
transportation has no kind yet; overall is the union of the others.

Before any language detail is frozen, a first comparison study takes the ISO 16757-5 silencer
example, with a manufacturer's VDI 3805 rectangular silencer as its real twin. It measures:

1. variant coverage, with every article row keeping its article number;
2. geometry, port and space agreement per variant (bounding box, volume, Hausdorff distance);
3. how many functions need code rather than the expression language;
4. authoring time and file size, and agreement between two ifcx-param evaluators.

The planned IFC4 export will be checked against the EN 17549-2 subset. Options for building
services are an IFCX binding of ISO 16757, or feeding a non-executable expression layer into
the part 1 revision.

## Conformance

The conformance suite is planned and does not exist yet. It would be data: definitions, inputs,
expected records, outputs and errors, organised by release
([ADR 0013](adr/0013-conformance-and-second-implementation.md)). A pass would be reported per
release and role, such as "ifcx-param 1.0 catalog evaluator". It is self-testing, not
buildingSMART certification.

| Role | Passes when |
|---|---|
| Reader | It loads every suite file, recomputes stamps and document digests, displays stored meshes and applies the baked-only port contract (how ports are read without an evaluator, still open). |
| Writer | Its files pass the reader checks, with digests, paths, stamps, row expansion (a catalog row written as one value key per input column) and catalog fields as the sketch specifies. |
| Evaluator | It produces bit-identical canonical records and the specified error codes for every case. |
| Exporter | Its exports meet the [export acceptance](adr/0012-ifc4-export.md#export-acceptance) criterion. |

Mesh comparison within a tolerance is a separate diagnostic. A planned second evaluator would
share the normative maths library, so it would not count as an external implementation.

## Governance, namespace, licence and IPR

We use a provisional publisher prefix, `ifclite::param::`, in the alpha examples. Every value
key carries it, so a rename would migrate every pilot file. Question for buildingSMART: should
pilot files use a neutral prefix such as `ifcxparam::` instead? If buildingSMART takes up the
work, we would ask it to decide who controls the namespace, schema registration, compatibility
and migration ([ADR 0001](adr/0001-ifcx-extension-namespace.md)).

Recommended licence defaults, not yet decided and without legal review
([ADR 0018](adr/0018-licence-and-output-grant.md)): a licence for specification prose, MPL-2.0
for reference code subject to dependency review, and a separate optional output-grant clause
for a future index. We have not established contributor rights, the grant's effect or
compatibility with buildingSMART contribution terms.

## Possible pilot participants

No client or external tool has committed to a pilot, and none has been asked.

| Participant type | Could gain | Blocks |
|---|---|---|
| A manufacturer with ETIM MC data in a national feed | Rows as browser-viewable IFCX objects and IFC4 types without CAD authoring | ISO 16757 and VDI 3805 tooling already serve building services; no native Revit or Archicad output |
| An open-source BIM authoring tool | A portable form for parameters kept next to stored geometry | No evaluator exists, and a planned Rust one may not suit its language |
| A content platform or national library | One neutral master instead of per-format maintenance | Per-format maintenance is their business |

## Open technical questions

Each is a trade-off on which comment is welcome.

1. A round `cutOut` envelope in v1.0 as a bridge to the v1.1 void, or should recessed products
   wait? Earlier coverage against a construct v1.1 replaces.
2. Should evaluation read catalog property columns and allow real-exponent `pow`? Richer
   products against a smaller hashed input and a simpler numeric core.
3. Should an optional accessory carry its own article number and GTIN? Complete orders against
   a more complex catalog model.
4. Should length inputs take allowed-value lists and segmented steps? Real catalogue ranges
   against more input forms to specify and test.
5. Should electrical ports carry fields beyond a free-text nominal size? Connectable cable data
   against a larger port schema to agree with ETIM.

## Strategic risks

| # | Risk | Mitigation |
|---|---|---|
| 1 | Scope exceeds capacity: four releases with no calendar. | v1.0 first and alone; later releases stay direction. |
| 2 | ifcx-param becomes a competing standard to ISO 16757 in ISO/TC 59/SC 13, which also publishes ISO 16739 (IFC); VDI 3805 and ETIM MC tooling already serve building services. | Contact WG 11 before any submission; the comparison study first; first classes weighed for less-covered domains. |
| 3 | No adopter beyond ifc-lite. | Standalone packages; items 2 and 3 of [Before a formal submission](#before-a-formal-submission). |
| 4 | No Revit or Archicad path; manufacturers keep `.rfa`. | A host exchange contract draft in v1.0. |
| 5 | IFC5 adopts a different procedural vocabulary. | Versioned record schema behind one mapping; re-check at each IFC5 release. |
| 6 | Authors used to Revit flex constraints reject the no-solver model. | Datums tested in v1.1 by porting named families. |
| 7 | The standard is seen as ifc-lite's format. | Namespace and migration decided with buildingSMART; external implementer before any submission. |

## Questions for the IFCX group

These three are asked now; answers shape the carrier before any formal submission. No review
of the expression language is requested yet.

1. **Merge precedence.** File A inlines a schema for a key as `Real`; file B inlines a schema
   for the same key as `String`. Federated A then B, the reference validator at commit 1a63082
   keeps B's schema for that key. This was found by reading the code, not by a run: the two
   example files share 15 keys with identical schemas, so they do not exercise it. Is that
   merge precedence intended?
2. **Publisher keys.** A property the stock schemas lack, such as the elbow's nominal diameter,
   takes a publisher key (`org.example::prop::NominalDiameter` in the
   [elbow example](examples/pipe-elbow.json)) rather than a `bsi::` key. Is that the intended
   route, and how would such a property enter the stock schemas?
3. **Procedural records.** Would the group consider procedural solid and boolean records for
   the core schema (related: draft #93, open #130)? If not, ifcx-param keeps its own record
   schema.

## Before a formal submission

A formal submission to buildingSMART would follow only when these are met:

1. **Comparison.** The ISO 16757 comparison study above is reported and WG 11 has been
   contacted.
2. **Publishers.** At least 50 definitions from at least 3 publishers other than ifc-lite.
3. **Implementers.** At least one implementation not by ifc-lite contributors passes the
   catalog suite, and its implementer attests the result.
4. **Coverage.** 80% of 20 ETIM MC classes, picked by ETIM or another third party, expressed in
   v1.0, measured by flex cases (published input sets with expected results) that pass without
   workarounds.
5. **Export acceptance.** Every published definition's exports pass the exporter criterion under
   [Conformance](#conformance).
6. **Author cost.** Median hours for 3 or more external authors to produce a conformant
   definition from an MC data sheet, recorded against their current `.rfa` time.
7. **Demo.** An ETIM MC row becomes an IFCX instance, and its IFC4 export opens with correct
   types in Revit and Archicad.
