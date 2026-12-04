# ifcx-param proposal

Status: draft for buildingSMART technical readers, December 2026. Owner: Louis Trümpler.
Terms are defined in the [glossary](spec-sketch.md#glossary); decisions are in the
[ADRs](adr/README.md); the ifc-lite build plan is in [implementation.md](implementation.md).

## Problem

Parametric building content is locked into one authoring tool per format, so a manufacturer
maintains one product as `.rfa`, `.gsm`, `.dwg` and SketchUp files. In IFC the intent is
gone: Revit, Archicad, Allplan and BricsCAD export evaluated geometry plus flat property
sets ([01](research/01-revit-families.md), [02](research/02-gdl-pythonparts.md),
[03](research/03-bricscad-autocad.md)). STEP parametric exchange (Parts 55, 108, 111) did
not reach wide production use, partly because it moved construction history and
constraints between kernels and solvers that solve differently
([04](research/04-catia-mcad-codecad.md)). IFC's parametric-looking entities
(`IfcPropertyDependencyRelationship`, bSDD dynamic properties) carry no machine-readable
formulas ([05](research/05-ifcx-ifc-parametrics.md)).

## Scope and non-goals

Scope: one open, text-based definition format that any tool can read, diff, evaluate and
validate, carried in IFCX, covering four object classes in four [releases](README.md#releases).
Only v1.0, catalog products, is specified in full.

Non-goals: exchanging construction history or constraints between kernels; any constraint
solver ([ADR 0002](adr/0002-declarative-core-and-datums.md)); executable code (a sandboxed
Wasm profile is reserved for v2); confidential definition logic; project-wide design
options, which belong to IFCX; exact-CAD maths; an OpenUSD runtime dependency; telemetry.
No proprietary file such as `.rfa` or `.gsm` is parsed or written. Host add-ins for Revit
and Archicad live outside this repository, and the standard defines only an open host
exchange contract ([ADR 0014](adr/0014-importers.md)), so v1.0 gives no native Revit or
Archicad objects.

## The design on one page

- **Definition.** One JSON document with `id` (`<dns-name>/<path>`) and `version`: typed
  inputs with units, enums, tables, derived values, checks, geometry operations and an
  interface. Expressions are typed, with units, no recursion and no unbounded loops, so a
  cost bound is known at load. Authors write them as text; published documents hold an AST
  ([ADR 0003](adr/0003-expression-language-units-and-geometric-types.md),
  [lowering](spec-sketch.md#lowering)). Values are stored in SI.
- **Numbers.** IEEE 754 binary64 in AST order. Every evaluator will run one pinned set of
  `sin`, `cos`, `tan` and `atan2`, shipped as Rust source and as a wasm module, so records
  compare bit for bit; meshes within a tolerance ([ADR 0004](adr/0004-numeric-determinism.md)).
- **Geometry.** Operations (`extrude`, `revolve`, `block`, `difference`, `union`, `mirror`,
  `repeat`, nested `use`, child `element`) emit procedural records in ifcx-param's own
  schema; a kernel meshes them ([ADR 0005](adr/0005-geometry-ops-emit-procedural-tier.md)).
- **Carrier.** A type node holds the definition pin, one attribute per input
  (`ifclite::param::value::<definitionKey>::<inputId>`), catalog fields and classification;
  occurrences inherit it. A generated schema types the value keys, and every file inlines
  every schema it uses ([ADR 0001](adr/0001-ifcx-extension-namespace.md),
  [carrier](spec-sketch.md#ifcx-carrier)).
- **Baked geometry.** Every successfully evaluated occurrence stores its meshes as child
  nodes with content-derived paths, plus a stamp: `inputsHash`, `sourceHash`, one
  `outputDigest` per representation and the digests of the documents evaluation read. A
  reader without an evaluator can check that the stamp matches the raw inputs and pinned
  documents; only an evaluator can check that the geometry follows from them
  ([ADR 0006](adr/0006-always-baked-geometry.md), [hashes](spec-sketch.md#hashes)).
- **Catalogs.** Variant tables and separate data packages with typed column roles
  (`input`, `lookup`, `article`, `gtin`, `gln`, `status`, `successor`, validity dates).
  Commercial columns never affect evaluation; packages carry no prices
  ([ADR 0007](adr/0007-types-instances-variant-tables-and-parameter-identity.md)).
- **Interface.** Anchors, ports with ETIM port code, connection types and nominal size,
  envelopes baked as `Clearance`, and from v1.1 outputs and voids
  ([ADR 0009](adr/0009-object-interface-anchors-ports-voids.md), [ports](spec-sketch.md#ports)).
- **Resolution and trust.** References are `id@version` plus a document digest. Loading is
  offline-first; a loader follows no URL unless its policy allows network. v1.0 is
  unsigned: a publisher name is a claim, anyone can publish a definition under any name,
  and only locally provisioned digest pins authorise evaluation
  ([ADR 0011](adr/0011-versioning-distribution-and-resolution.md)). A normative resource
  profile bounds evaluation ([ADR 0017](adr/0017-resource-limits.md)).
- **IFC export.** IFC4 and IFC4.3 with specific types, representation maps where
  occurrences share a body, a parameter property set, catalog fields, classification and a
  library reference back to the definition ([ADR 0012](adr/0012-ifc4-export.md)).

Choices draw on Revit families, Archicad GDL, Allplan PythonParts, BricsCAD, CATIA, Onshape
FeatureScript and ETIM MC ([research](README.md#documents)). Kept: type catalogs, flexing as
a test, per-view 2D, baked geometry next to the recipe. Dropped: solvers, scripts, ambient
context, references to B-rep faces.

## Relation to existing work

**IFC5 and IFCX.** IFCX is alpha. In IFC5-development issue #5, aothms describes IFCX as
"reliability/explicit first", with room for "embedding secondary schemas in the exchange
where much richer parametric intent can be encoded". PR #93, open and unmerged, sketches
procedural geometry as a supplement to explicit geometry; ifcx-param's record schema
follows its vocabulary. PR #130, also open and unmerged, is the owner's own proposal for a
minimal mesh tier; it leaves out the procedural tier. Neither is part of IFCX today, so
ifcx-param keeps its records inside the evaluator and files store meshes
([05](research/05-ifcx-ifc-parametrics.md)).

**bSDD.** bSDD holds the vocabulary; definitions hold the logic. Schedulable inputs carry a
dictionary URI and schedules group by `(uri, portCode?)`; enum members carry codes for ETIM
value codes; definitions cite ETIM MC classes from the bSDD dictionary
`https://identifier.buildingsmart.org/uri/etim/etim-mc/2025` (Preview) in `classification`.
Publishers may publish their own input vocabularies in bSDD; the format does not require
it. bSDD dynamic properties (`IsDynamic`, `DynamicParameterPropertyCodes`, from ISO 23386)
name what a value depends on, and bSDD's documentation says "There is no field in bSDD to
define the exact equation of the formula in a machine-interpretable form." A definition
supplies that equation for one product; it does not change bSDD.

**IDS.** IDS 1.0 targets IFC2X3, IFC4 and IFC4X3_ADD2 and has no IFC5 version, so today it
applies to the IFC export: `entity` facets check the specific type; `property` facets check
parameter values in `IfcxParam_Values` (one property per input, IFC measure types) and the
catalog fields `Manufacturer`, `ArticleNumber`, `GTIN` and `DefinitionURI`;
`classification` facets check the ETIM MC reference; `attribute` and `material` facets
check type attributes and materials. How IDS will address IFCX attributes is open, and we
ask the group. Ranges and enums in a definition constrain evaluation; IDS stays the
project's requirement check.

**ISO 16757 and VDI 3805.** ISO 16757 (data structures for electronic product catalogues for
building services) is the closest standard. Part 2 (2016) models product shapes, ports and
functional spaces, and derives variant geometry from a generic parametric CSG model
([ISO 16757-2](https://www.iso.org/standard/62080.html)). Part 5 (2025) covers exchange
through IFC, including parametric geometry and generating IFC geometry for selected
variants ([ISO 16757-5](https://www.iso.org/standard/85071.html)). It descends from VDI
3805 ([Blatt 1, 2022](https://www.dinmedia.de/de/technische-regel/vdi-3805-blatt-1/350219035)),
which manufacturers publish today, for example
[TROX](https://www.trox.de/bim/daten-nach-vdi-3805-c84ad7a7428039d9.pdf).
Why not an IFCX binding of ISO 16757-2? We have read only public catalogue descriptions,
not the standard texts, so we cannot say whether its parametric model meets the
requirements here: bit-identical records across implementations, a load-time cost bound,
and limits for untrusted content. Its scope is building services, while v1.1 to v1.3
target openings, layered systems and generative assemblies. For building services such a
binding may be the better answer. We intend to contact the committee responsible for
ISO 16757 before v1.0 is announced and settle this with them; an ISO 16757 importer is a
candidate either way.

**ISO 23387** (data templates, 2nd edition 2025) links data templates to IFC classes and
dictionaries under ISO 12006-3 and supplies no geometry; input URIs can point at properties
defined through such templates. Titles, editions and scope in this section were checked
against public catalogue pages, not the texts.

**ETIM MC** defines, per product class, parameter tables, a fixed frame, numbered ports with
connection types, and installation and functional spaces, but no geometry function. ifcx-param
adds the geometry function and keeps the MC conventions: `classification`,
`frameConvention: "etim-mc"` with a lint, port `code` and `connectionTypes`, `nominalSize`
as text, and a display unit per input over SI storage
([ETIM MC Guidelines 2.0](https://www.etim-international.com/wp-content/uploads/2026/01/ETIM-Modelling-Class-Guidelines-2.0.pdf)).
During review, definitions for MC000072 and MC000287 were drafted from public bSDD data. An
MC importer and a batch CLI are planned for M1b; exchange format details are unverified.

**CADENAS** (PARTsolutions, 3Dfindit) offers ETIM MC conformant BIM models generated from
manufacturers' ETIM data, published to plug-ins for Revit, Archicad, Allplan, SketchUp, Tekla
([CADENAS on ETIM MC](https://cadenas.de/es/news/implement-etim-modeling-classes-mc-with-cadenas)),
and announced a manufacturer-neutral BIM library with ETIM Deutschland
([cooperation](https://www.cadenas.de/it/news/etim-deutschland-and-cadenas-will-jointly-provide-bim-data-for-etim-mc)).
Prices are not public; whether CADENAS charges per format is unverified.

## Releases

v1.0, catalog products, is announced first; v1.1 to v1.3 follow per object class
([table](README.md#releases)).

## Conformance and certification

The suite is data: definitions, inputs, expected records, outputs and errors, organised by
release, to be published standalone with the reference evaluator
([ADR 0013](adr/0013-conformance-and-second-implementation.md)). Records are compared bit
for bit; meshes within a tolerance the verifier chooses.

Proposed: the maintainers publish the suite and runner; an implementer runs it and
publishes the report with suite and language versions. A pass is named per release and
role, such as "ifcx-param 1.0 catalog evaluator". Roles: reader (stamps, digests, baked-only
port contract), evaluator (record-level suite), exporter (the
[export acceptance bar](implementation.md#export-acceptance-bar)). How this relates to
buildingSMART software certification and the validation service is open.

## Governance, namespace, licence and IPR

ifcx-param is maintained in the ifc-lite repository under the publisher prefix
`ifclite::param::`. On adoption the keys are renamed by a published migration and
governance moves to the group buildingSMART names ([ADR 0001](adr/0001-ifcx-extension-namespace.md)).
Recommendations awaiting the owner and legal review
([ADR 0018](adr/0018-licence-and-output-grant.md)): specification text under CC-BY-4.0;
reference code under the repository's licence, MPL-2.0; text written so it can be
contributed under buildingSMART's IPR policy. An output grant (evaluated geometry and
parameter values may be embedded, modified and redistributed without attribution, AS IS,
without warranty) is the reference index's listing policy and a recommended clause, not a
condition of format conformance; it does not cover commercial catalog columns. Definitions
may carry a `disclaimer`.

## Adopters and manufacturer value

No public client will specify a format with one implementation. First adopters:

| Adopter | Gains | Blocks |
|---|---|---|
| A manufacturer with ETIM MC data in a 2BA or similar national feed | MC rows would become browser-viewable IFCX objects and IFC4 types without CAD authoring | CADENAS sells this already; no native Revit or Archicad output until a host add-in exists; flexing in a project needs a digest pin from its administrator |
| Bonsai/IfcOpenShell | A portable form for parameters kept next to baked geometry (reported on the OSArch forum: [1](https://community.osarch.org/discussion/comment/26910/), [2](https://community.osarch.org/discussion/comment/24127/); not re-read) | A Rust evaluator for a Python-first tool until the standalone wheel ships; a maintainer's public doubt that IFC will define parametric rules beyond standard cases |
| A content platform or national library, about a year after v1.0 | One neutral master instead of per-format maintenance | Platforms sell per-format maintenance |

For a manufacturer, one master per product yields IFCX with baked geometry and IFC4 types.
A catalog change (article number, GTIN, status, successor) repins the type node and changes
no definition pin and no `sourceHash`. Catalog fields (`manufacturer`, `uri`, article data)
are mandatory in the format and conformant exporters keep them; nothing prevents a third
party from stripping them. In return the definition logic is public.

## Measurable outcomes

1. **Publishers.** At least 50 definitions from at least 3 publishers other than ifc-lite.
2. **Implementers.** At least one implementation not by ifc-lite contributors passes the
   catalog suite (target: Bonsai/IfcOpenShell).
3. **Coverage.** Share of the 20 highest-volume ETIM MC classes in the chosen domain that
   v1.0 expresses without workarounds, by flex cases. Target 80%.
4. **Export acceptance.** Share of published definitions whose exports meet the
   [export acceptance bar](implementation.md#export-acceptance-bar). Target 100%.
5. **Author cost.** Median hours for 3 or more external authors to produce a conformant
   definition from an MC data sheet, against their current `.rfa` time.

## Evidence gate

The formal proposal to buildingSMART (M6) starts only when outcomes 1 and 2 are met and a
demo shows an ETIM MC data row becoming an IFCX instance and an IFC4 export that opens with
correct types in Revit and Archicad.

## Strategic risks

Ranked by likelihood times damage; reviewed, with the outcomes, at every milestone exit.

| # | Risk | Mitigation |
|---|---|---|
| 1 | Scope exceeds capacity: nine milestones, no calendar or staffing. | v1.0 announced alone; owner question 6. |
| 2 | No adopter beyond ifc-lite. | Standalone packages; IfcOpenShell asked to review at M0; outcomes 1 and 2. |
| 3 | No Revit or Archicad path while host add-ins are missing; manufacturers keep `.rfa`. | Host exchange contract draft at M1b. |
| 4 | ISO 16757, VDI 3805, CADENAS and ETIM MC tooling already serve building services. | Liaison on ISO 16757; ISO 16757 importer candidate; first classes weighed for less-covered domains. |
| 5 | Licence and IPR undecided, so no group can review the text. | Recommendations above; owner questions 2 and 5 before circulation. |
| 6 | IFC5 adopts a different procedural vocabulary. | Versioned record schema behind one mapping; re-check at each IFC5 release. |
| 7 | Authors used to Revit flex constraints reject the no-solver model. | Datums tested in M2 by porting named families. |
| 8 | The standard is seen as ifc-lite's format. | Prefix renamed on adoption; external implementer before the proposal. |

## What we ask of buildingSMART now

1. Feedback from the IFC5/IFCX group on carrying parametric definitions as an optional IFCX
   extension that never replaces explicit geometry.
2. Guidance on namespace and schema registration: whether `ifclite::param::` is acceptable
   for now, and how a later rename and a published core schema should be registered.
3. Which Room or group should look at this, and the route to a formal proposal.

We do not ask for adoption, and will not until an implementation outside ifc-lite passes the suite.

## Questions for the owner

(1) Room and sponsor in buildingSMART. (2) Specification licence and IPR route: confirm or
change the recommendations above. (3) The three first ETIM MC classes for M1b. (4) Who
writes the independent TypeScript evaluator. (5) Who reviews the output grant and
disclaimer legally, and by when. (6) Staffing and calendar for M0 to M1d. (7) Ratify or cut
the draft ADRs, the parts of accepted ADRs changed in review, and the release cut before
any external circulation.
