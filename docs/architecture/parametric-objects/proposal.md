# ifcx-param proposal

Status: draft for buildingSMART technical readers, December 2026. Author: Louis Trümpler, who
maintains ifc-lite ("the owner" in these documents). The specification text is not yet
licensed for reuse ([ADR 0018](adr/0018-licence-and-output-grant.md)). Terms are defined in
the [glossary](spec-sketch.md#glossary); decisions are in the [ADRs](adr/README.md).

## Problem

A manufacturer that supports Revit, Archicad, AutoCAD and SketchUp maintains one product
four times, because each parametric format works only in its own tool. IFC exports keep the
shape and properties but drop the formulas ([01](research/01-revit-families.md),
[02](research/02-gdl-pythonparts.md), [03](research/03-bricscad-autocad.md)). STEP's
parametric parts are rarely used, because kernels solve constraints differently
([04](research/04-catia-mcad-codecad.md)). IFC has a slot for a formula but no language for
it, and ISO 16757-5 fills that slot with JavaScript ([below](#iso-16757-and-vdi-3805)).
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

- **Definition.** One JSON document with `id` (`<dns-name>/<path>`) and `version`: typed
  inputs with units, enums, tables, derived values, checks, geometry operations and an
  interface. The draft requires load-time checks that reject cycles and evaluation beyond
  fixed limits on nodes, rows and iterations ([ADR 0017](adr/0017-resource-limits.md)); a
  bounded evaluation returns a result or a specified error. Authors write expressions as text;
  published documents hold an abstract syntax tree (AST)
  ([ADR 0003](adr/0003-expression-language-units-and-geometric-types.md),
  [lowering](spec-sketch.md#lowering)). Values are stored in SI.
- **Numbers.** IEEE 754 binary64 in AST order. Conformance would require bit-identical
  canonical records; trigonometry is pending as one specified algorithm
  ([ADR 0004](adr/0004-numeric-determinism.md)).
- **Geometry.** v1.0 operations (`extrude`, `revolve`, `block`, `difference`, `union`,
  `mirror`, `repeat`, nested `use`, child `element`) emit procedural records in ifcx-param's
  own schema; a kernel meshes them ([ADR 0005](adr/0005-geometry-ops-emit-procedural-tier.md)).
- **Carrier.** A type node holds the definition pin (`id@version` plus document digest), one
  attribute per input, catalog fields and classification; occurrences inherit it. A schema
  generated from the definition types the value keys, and a file inlines every schema it uses
  ([ADR 0001](adr/0001-ifcx-extension-namespace.md), [carrier](spec-sketch.md#ifcx-carrier)).
  The carrier targets the IFCX alpha encoding and will be redone for the post-alpha form.
- **Stored geometry.** The file stores the computed meshes with a stamp and digests
  ([hashes](spec-sketch.md#hashes)), so readers can display them directly. Without an
  evaluator a reader can check the stamp and digests, not that the bake is correct, so it
  reports `unverified` ([ADR 0006](adr/0006-always-baked-geometry.md)).
- **Catalogs.** Variant tables and separate data packages with typed column roles. Commercial
  columns (article, GTIN, status, successor, dates, text) do not affect evaluation; packages
  carry no prices ([ADR 0007](adr/0007-types-instances-variant-tables-and-parameter-identity.md)).
  For manufacturers: an article-only change in a separately pinned package leaves the
  definition pin unchanged. The definition logic is public, and nothing prevents a third
  party from stripping catalog fields.
- **Interface.** Anchors, ports with ETIM port code, connection types and nominal size,
  envelopes baked as `Clearance`, and from v1.1 outputs and voids
  ([ADR 0009](adr/0009-object-interface-anchors-ports-voids.md), [ports](spec-sketch.md#ports)).
- **Resolution and trust.** References are `id@version` plus a document digest; a file can
  include every dependency; fetching is off unless policy allows it, and fetch locations
  come only from local policy, never from model data; v1.0 is unsigned
  ([ADR 0011](adr/0011-versioning-distribution-and-resolution.md)).
- **IFC export (planned).** IFC4 and IFC4.3 with specific types, representation maps where
  occurrences share a body, a parameter property set, catalog fields, classification and a
  library reference back to the definition ([ADR 0012](adr/0012-ifc4-export.md)).

## Relation to existing work

**IFC5 and IFCX.** IFCX, the JSON encoding of IFC5, is alpha. The public
[IFC5-development](https://github.com/buildingSMART/IFC5-development) repository calls its
content preliminary examples, and their alpha vocabulary has no procedural geometry. Two
draft pull requests and one open proposal touch this area: draft
[#93](https://github.com/buildingSMART/IFC5-development/pull/93) sketches 2D window-frame
profiles as supplementary data, without extrusion; draft
[#105](https://github.com/buildingSMART/IFC5-development/pull/105) moves component types to
JSON Schema; open [#130](https://github.com/buildingSMART/IFC5-development/pull/130) proposes
a minimal JSON triangle-mesh tier. The alpha reference viewer fetches import URLs without
integrity checks, so the example files carry no imports
([ADR 0001](adr/0001-ifcx-extension-namespace.md)). A comment on
[issue #5](https://github.com/buildingSMART/IFC5-development/issues/5) (2024-12-16, personal,
not a group decision) describes IFCX as explicit geometry first, with room for secondary
schemas that carry parametric intent. ifcx-param is a candidate for such a schema.

**bSDD** supplies property definitions; a definition specifies how an input such as
width changes the product. The basin's width cites `https://identifier.buildingsmart.org/uri/etim/etim/10.0/prop/EF004567` ("Width/diameter",
dimension length, unit mm, status Active on 2026-12-04 from
`https://api.bsdd.buildingsmart.org/api/Property/v5?uri=` plus that URI). bSDD dynamic
properties (`IsDynamic`, `DynamicParameterPropertyCodes`) name what a value depends on, and
bSDD's documentation says "There is no field in bSDD to define the exact equation of the
formula in a machine-interpretable form." A definition supplies that equation for one product.

**IDS** 1.0 targets IFC2X3, IFC4 and IFC4X3_ADD2, not IFC5, so it applies to the planned IFC
export: one IDS file would check the exported entity, classification and `IfcxParam_Values`.
It cannot show that a formula was evaluated correctly.

**ISO 23387:2025** describes machine-interpretable data templates linked to ISO 12006-3
dictionaries; an input URI can point at a property defined through one.

**ETIM MC.** ETIM Modelling Classes fix, per product class, a reference drawing, a frame
and the connection and clearance data a model needs
([guidelines](https://www.etim-international.com/wp-content/uploads/2026/01/ETIM-Modelling-Class-Guidelines-2.0.pdf),
not reachable on 2026-12-04). They hold values, not a rule that builds the shape; a
definition supplies the rule. The examples' port codes and sizes are our reading, not
checked against a manufacturer feed. No ETIM body has committed to this work.

## ISO 16757 and VDI 3805

ISO 16757 already standardises most of the domain model for building-services catalogues:
inputs, article tables, ports and space types. It is used mainly as its German predecessor
VDI 3805, whose site lists 22 software vendors with an interface ([vdi3805.eu](https://www.vdi3805.eu/vdi-3805/software-anbieter),
[research 08](research/08-iso-16757-vdi-3805.md)). ISO 16757-5:2025 carries the catalogue in
IFC and its clause 8 defines "JavaScript (ECMA script) functions" (table of contents in the
[public sample](https://cdn.standards.iteh.ai/samples/iso/iso-16757-5-2025/b433235064b944158f4dfcdb816e438b/iso-16757-5-2025.pdf)).
CADENAS is reported to generate ETIM MC conformant models from manufacturers' data
(unverified: the cited pages now redirect). A revision of part 1,
ISO/AWI 16757-1, started on 2026-04-23 in ISO/TC 59/SC 13/WG 11
([DIN project page](https://www.din.de/en/getting-involved/standards-committees/nabau/projects/wdc-proj:din21:402225415)).
ifcx-param differs in three things: evaluation without executable code, an open conformance
suite with public examples, and carriage in IFCX with stored geometry. The table uses public
previews and papers only:

| ifcx-param feature | ISO 16757 / VDI 3805 |
|---|---|
| Typed, unit-aware inputs | Yes, dictionary properties with IFC units |
| Variant tables with article rows | Yes |
| Evaluation without executable code | No: JavaScript functions (Part 5), script functions (VDI 3805) |
| Geometry operations | Partly: CSG primitives, booleans, 22 building-services primitives; general sweep unverified |
| Stored mesh beside the parameters | Not evidenced |
| Typed ports | Yes: media, fastening, control |
| Clearance envelopes | Yes, five space types |
| Carrier | IFC via the EN 17549-2 subset, not IFCX or JSON |
| IFC4 types and property sets | Partly: proxy types in a project library |
| Public conformance suite, open implementation | None found |

ISO 16757-2 names five space types
([public sample](https://cdn.standards.iteh.ai/samples/62080/b0a642c4da6d44a6b634ee6ccc422d4c/ISO-16757-2-2016.pdf)): overall, minimum operation, access, placement and
transportation, installation. Proposed mapping: envelope `installation` to installation,
`functional` to minimum operation, `operation` and `maintenance` to access; placement and
transportation has no kind yet; overall is the union of the others.

Before any language detail is frozen, M0 compares the two on the ISO 16757-5 silencer
example, with a manufacturer's VDI 3805 rectangular silencer as its real twin. It measures:

1. variant coverage, with every article row keeping its article number;
2. geometry, port and space agreement per variant (bounding box, volume, Hausdorff distance);
3. how many functions need code rather than the expression language;
4. authoring time and file size, and agreement between two ifcx-param evaluators.

The planned IFC4 export will be checked against the EN 17549-2 subset. Options for building
services are an IFCX binding of ISO 16757, or feeding a non-executable expression layer into
the part 1 revision.

## Conformance

The suite is data: definitions, inputs, expected records, outputs and errors, organised by
release ([ADR 0013](adr/0013-conformance-and-second-implementation.md)). A pass is reported
per release and role, such as "ifcx-param 1.0 catalog evaluator". It is self-testing, not
buildingSMART certification.

| Role | Passes when |
|---|---|
| Reader | It loads every suite file, recomputes stamps and document digests, displays stored meshes and applies the baked-only port contract (how ports are read from the derived record without an evaluator, an M1b item). |
| Writer | Its files pass the reader checks, with digests, paths, stamps, row expansion (a catalog row written as one value key per input column) and catalog fields as the sketch specifies. |
| Evaluator | It produces bit-identical canonical records and the specified error codes for every case. |
| Exporter | Its exports meet the [export acceptance](adr/0012-ifc4-export.md#export-acceptance) criterion. |

Mesh comparison within a tolerance is a separate diagnostic. The planned second evaluator
(author open) shares the normative math and is not an external adopter.

## Governance, namespace, licence and IPR

We use a provisional publisher prefix, `ifclite::param::`, in the alpha examples. Every value
key carries it, so a rename would migrate every pilot file; pilot files could use a neutral
prefix such as `ifcxparam::` instead (open). If buildingSMART takes up the work, we would ask
it to decide namespace ownership, schema registration, compatibility and migration
([ADR 0001](adr/0001-ifcx-extension-namespace.md)).

For owner and legal review ([ADR 0018](adr/0018-licence-and-output-grant.md)): a proposed
licence for specification prose, MPL-2.0 for reference code subject to dependency review, and
a separate optional output-grant clause for a future index. We have not established
contributor rights, the grant's effect or compatibility with buildingSMART contribution terms.

## Potential pilot participants

No public client or external tool has committed to a pilot. Possible participants:

| Participant | Could gain | Blocks |
|---|---|---|
| A manufacturer with ETIM MC data in a national feed | Rows as browser-viewable IFCX objects and IFC4 types without CAD authoring | ISO 16757, VDI 3805 and CADENAS tooling already serve building services; no native Revit or Archicad output |
| Bonsai/IfcOpenShell | A portable form for parameters kept next to stored geometry | A Rust evaluator for a Python-first tool until a standalone wheel ships |
| A content platform or national library | One neutral master instead of per-format maintenance | Per-format maintenance is their business |

## Measurable outcomes

1. **Publishers.** At least 50 definitions from at least 3 publishers other than ifc-lite.
2. **Implementers.** At least one implementation not by ifc-lite contributors passes the
   catalog suite, and its implementer attests the result.
3. **Coverage.** Share of 20 ETIM MC classes, picked by ETIM or another third party, that
   v1.0 expresses, measured by flex cases that pass without workarounds. Target 80%.
4. **Export acceptance.** Share of published definitions whose exports pass the exporter
   criterion under [Conformance](#conformance). Target 100%.
5. **Author cost.** Median hours for 3 or more external authors to produce a conformant
   definition from an MC data sheet, against their current `.rfa` time.

## Strategic risks

The ordering is the author's judgment, revisited at each milestone. Numbered questions are in
the [README](README.md#questions-for-the-owner).

| # | Risk | Mitigation |
|---|---|---|
| 1 | Scope exceeds capacity: eleven milestones, no calendar or staffing. | v1.0 announced alone; question 6. |
| 2 | ifcx-param becomes a competing standard to ISO 16757 in the same SC 13 that owns IFC; VDI 3805, CADENAS and ETIM MC tooling already serve building services. | [Evidence gate](#evidence-gate); first classes weighed for less-covered domains. |
| 3 | No adopter beyond ifc-lite. | Standalone packages; invite an IfcOpenShell reviewer after owner clearance; outcomes 1 and 2. |
| 4 | No Revit or Archicad path; manufacturers keep `.rfa`. | Host exchange contract draft at M1b. |
| 5 | Licence and IPR undecided, so no group can review the text. | Questions 2 and 5 before circulation. |
| 6 | IFC5 adopts a different procedural vocabulary. | Versioned record schema behind one mapping; re-check at each IFC5 release. |
| 7 | Authors used to Revit flex constraints reject the no-solver model. | Datums tested in M2 by porting named families. |
| 8 | The standard is seen as ifc-lite's format. | Namespace and migration decided with buildingSMART; external implementer before any submission. |

## What we ask of buildingSMART now

Draft for the owner. Questions only the IFCX group can answer:

1. When a federated file carries two schemas for one key, the reference validator keeps the
   last one. Is that merge precedence intended?
2. A property the stock schemas lack, such as the elbow's nominal diameter, takes a
   publisher key rather than a `bsi::` key. Is that the intended route, and how would such a
   property enter the stock schemas?
3. Should solid and boolean records go upstream into IFC5 PR #93 rather than stay in
   ifcx-param's own record schema?

No review of the expression language is requested yet.

## Evidence gate

Informal input on the carrier is sought after the M0 comparison is reported and WG 11 has
been contacted. A formal submission (M6) would follow only when outcomes 1 and 2 are met and
a demo shows an ETIM MC row becoming an IFCX instance and an IFC4 export that opens with
correct types in Revit and Archicad.
