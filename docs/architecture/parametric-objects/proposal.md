# ifcx-param proposal

Status: draft for buildingSMART technical readers, December 2026. Owner: Louis Trümpler.
Terms are defined in the [glossary](spec-sketch.md#glossary); decisions are in the
[ADRs](adr/README.md); the ifc-lite build plan is in [implementation.md](implementation.md).

## Problem

Parametric building content is locked into one authoring tool per format, so a manufacturer
maintains one product as `.rfa`, `.gsm`, `.dwg` and SketchUp files. Typical vendor IFC exports
retain evaluated geometry and properties but do not preserve portable family formulas
([01](research/01-revit-families.md), [02](research/02-gdl-pythonparts.md),
[03](research/03-bricscad-autocad.md)). STEP parametric exchange (Parts 55, 108, 111) did
not reach wide production use, partly because it moved construction history and
constraints between kernels and solvers that solve differently
([04](research/04-catia-mcad-codecad.md)). In IFC, `IfcPropertyDependencyRelationship` has an
optional `Expression` of type `IfcText`; the entity does not specify a portable expression
language. bSDD dynamic properties name dependencies but hold no equation
([05](research/05-ifcx-ifc-parametrics.md)).

## Scope and non-goals

Scope: one open, text-based definition format that tools can read, diff, evaluate and
validate, carried in IFCX, covering four object classes in four [releases](README.md#releases).
The sketch gives the most detail for catalog products. Grammar, operation schemas, and
several reader and export rules are still open.

Non-goals: exchanging construction history or constraints between kernels; a constraint
solver in evaluation ([ADR 0002](adr/0002-declarative-core-and-datums.md)); executable code;
confidential definition logic; project-wide design options, which belong to IFCX; exact-CAD
maths; an OpenUSD runtime dependency; telemetry. No proprietary file such as `.rfa` or `.gsm`
is parsed or written. Host add-ins for Revit and Archicad are separate products outside this
repository and are not demonstrated here; the standard defines only an open host exchange
contract ([ADR 0014](adr/0014-importers.md)), so v1.0 gives no native Revit or Archicad objects.

## The design on one page

- **Definition.** One JSON document with `id` (`<dns-name>/<path>`) and `version`: typed
  inputs with units, enums, tables, derived values, checks, geometry operations and an
  interface. The draft requires load-time checks that reject cycles and evaluation beyond its
  defined cost model; a bounded evaluation returns a result or a specified error. Authors
  write expressions as text; published documents hold an AST
  ([ADR 0003](adr/0003-expression-language-units-and-geometric-types.md),
  [lowering](spec-sketch.md#lowering)). Values are stored in SI.
- **Numbers.** IEEE 754 binary64 in AST order. Conformance would require bit-identical
  canonical records; the plan is one pinned implementation of `sin`, `cos`, `tan` and
  `atan2` that every evaluator runs. The math algorithm and record vectors are pending
  ([ADR 0004](adr/0004-numeric-determinism.md)).
- **Geometry.** v1.0 operations (`extrude`, `revolve`, `block`, `difference`, `union`,
  `mirror`, `repeat`, nested `use`, child `element`) emit procedural records in ifcx-param's
  own schema; a kernel meshes them ([ADR 0005](adr/0005-geometry-ops-emit-procedural-tier.md)).
- **Carrier.** A type node holds the definition pin, one attribute per input, catalog fields
  and classification; occurrences inherit it. A schema generated from the definition types the
  value keys, and a file inlines every schema it uses
  ([ADR 0001](adr/0001-ifcx-extension-namespace.md), [carrier](spec-sketch.md#ifcx-carrier)).
- **Stored geometry.** The file stores the computed meshes and fingerprints of the source
  data and output ([hashes](spec-sketch.md#hashes)). Readers can display the meshes directly.
  A reader without an evaluator can check the fingerprints against the raw inputs and the
  bytes of the listed pinned documents. It cannot check that the dependency list is complete,
  that context is current, or that the bake is correct
  ([ADR 0006](adr/0006-always-baked-geometry.md)).
- **Catalogs.** Variant tables and separate data packages with typed column roles. Commercial
  columns (article, GTIN, status, successor, dates, text) do not affect evaluation; packages
  carry no prices ([ADR 0007](adr/0007-types-instances-variant-tables-and-parameter-identity.md)).
- **Interface.** Anchors, ports with ETIM port code, connection types and nominal size,
  envelopes baked as `Clearance`, and from v1.1 outputs and voids
  ([ADR 0009](adr/0009-object-interface-anchors-ports-voids.md), [ports](spec-sketch.md#ports)).
- **Resolution and trust.** References are `id@version` plus a document digest. A file can
  include every dependency. A loader fetches a missing document only when the deployment's
  policy allows it, as a separate step: https only, no private address ranges, digest checked
  on the raw bytes before parsing. v1.0 is unsigned: a publisher name is a claim, and a pin
  list provisioned outside the file decides what may be evaluated. Pinning is an authorisation
  policy, not proof of identity, rights or safety
  ([ADR 0011](adr/0011-versioning-distribution-and-resolution.md)). The draft proposes shared
  resource counters and error codes; limits, their precedence and test vectors remain open
  ([ADR 0017](adr/0017-resource-limits.md)).
- **IFC export (planned).** IFC4 and IFC4.3 with specific types, representation maps where
  occurrences share a body, a parameter property set, catalog fields, classification and a
  library reference back to the definition ([ADR 0012](adr/0012-ifc4-export.md)).

Choices draw on Revit, GDL, PythonParts, BricsCAD, CATIA, FeatureScript and ETIM MC
([research](README.md#documents)). Catalog rows supply input values; tests vary those inputs
and check the result. Authored 2D symbols are a later proposal.

## Relation to existing work

**IFC5 and IFCX.** IFCX is alpha. In a comment on IFC5-development
[issue #5](https://github.com/buildingSMART/IFC5-development/issues/5), a contributor
describes IFCX as "reliability/explicit first", with room for "embedding secondary schemas in
the exchange where much richer parametric intent can be encoded". Open pull requests
[#93](https://github.com/buildingSMART/IFC5-development/pull/93) (procedural geometry as a
supplement to explicit geometry) and [#130](https://github.com/buildingSMART/IFC5-development/pull/130)
(the owner's minimal mesh tier) are experiments, not roadmap decisions. ifcx-param's record
schema follows #93's vocabulary and stays inside the evaluator; files store meshes.

**bSDD** supplies property definitions. A definition can use a bSDD URI to identify an input
such as width; the definition specifies how width changes the product. The basin's width
cites `https://identifier.buildingsmart.org/uri/etim/etim/10.0/prop/EF004567` ("Width/diameter",
dimension length, unit mm, status Active in the bSDD API on 2026-12-04). bSDD dynamic
properties (`IsDynamic`, `DynamicParameterPropertyCodes`) name what a value depends on, and
bSDD's documentation says "There is no field in bSDD to define the exact equation of the
formula in a machine-interpretable form." A definition supplies that equation for one product.

**IDS** 1.0 targets IFC2X3, IFC4 and IFC4X3_ADD2 and has no IFC5 version, so it applies to
the planned IFC export. IDS checks exported values: one IDS file would check the exported
entity, classification and the properties in `IfcxParam_Values`. A property facet checks a
serialised value; it cannot show that a formula was evaluated correctly. How IDS will address
IFCX attributes is open.

**ISO 23387:2025**, per its public catalogue page, describes machine-interpretable data
templates and guidance for linking them to classifications in ISO 12006-3 dictionaries. An
input URI can point at a property defined through such a template.

**ETIM MC.** The ETIM MC Guidelines 2.0 define class reference drawings, parameter
conventions, and applicable connection and clearance data
([guidelines](https://www.etim-international.com/wp-content/uploads/2026/01/ETIM-Modelling-Class-Guidelines-2.0.pdf)).
ifcx-param supplies a rule an evaluator can run to create a product shape from those values.
The examples' port codes, connection types and sizes are plausible readings, not checked
against a manufacturer feed. During review, definitions for MC000072 and MC000287 were drafted
from public bSDD class data; the drafts are not published. No ETIM body or member has
committed to this work. CADENAS states that it generates ETIM MC conformant BIM models from
manufacturers' ETIM data ([CADENAS](https://cadenas.de/es/news/implement-etim-modeling-classes-mc-with-cadenas))
and has announced a neutral library with ETIM Deutschland
([cooperation](https://www.cadenas.de/it/news/etim-deutschland-and-cadenas-will-jointly-provide-bim-data-for-etim-mc)).

## ISO 16757 and VDI 3805

ISO 16757 already standardises most of the domain model for building-services catalogues:
inputs, article tables, ports and space types. It is used in practice mainly as its German
predecessor VDI 3805, with manufacturer catalogues and more than 20 software interfaces
([research 08](research/08-iso-16757-vdi-3805.md)). ifcx-param differs in three things:
evaluation without executable code, an open conformance suite with public examples, and
carriage in IFCX with stored geometry. Everything below is from public summaries, previews and
papers, not the paywalled texts.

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

Before any language detail is frozen, M0 compares the two on one product: the silencer worked
example in ISO 16757-5, with a manufacturer's rectangular silencer published as VDI 3805 data
as its real twin. It measures variant coverage (every article row with the same article
number), geometry agreement per variant (bounding box, volume, Hausdorff distance), ports and
space envelopes, how many functions need code rather than the expression language, authored
and file size, and agreement between two ifcx-param evaluators. M0 also aligns the envelope
kinds with the ISO 16757 space types (names unverified). We intend to seek liaison with the
owning working group, ISO/TC 59/SC 13/WG 11. The planned IFC4 export will be checked against
the EN 17549-2 subset. For building services an IFCX binding of ISO 16757 remains an option.

## Conformance

The suite is data: definitions, inputs, expected records, outputs and errors, organised by
release ([ADR 0013](adr/0013-conformance-and-second-implementation.md)). A pass is reported
per release and role, such as "ifcx-param 1.0 catalog evaluator", with suite and language
versions. It is self-testing, not buildingSMART certification. Proposed pass criteria:

| Role | Passes when |
|---|---|
| Reader | It loads every suite file, recomputes stamps and document digests, displays stored meshes and applies the baked-only port contract. |
| Writer | Its files pass the reader checks, with digests, paths, stamps, row expansion and catalog fields as the sketch specifies. |
| Evaluator | It produces bit-identical canonical records and the specified error codes for every case. |
| Exporter | Its IFC is valid for the named schema and keeps the data in the [export acceptance bar](implementation.md#export-acceptance-bar). |

Mesh comparison within a tolerance is a separate diagnostic. ifc-lite's planned second
evaluator shares the normative math and is not an external adopter.

## Governance, namespace, licence and IPR

We use a provisional publisher prefix, `ifclite::param::`, in the alpha examples. If
buildingSMART takes up the work, we would ask it to decide namespace ownership, schema
registration, compatibility and migration. Open: who is the authority for generated and core
schemas, how two pinned versions that claim one key coexist, and who owns a key migration
([ADR 0001](adr/0001-ifcx-extension-namespace.md)).

For owner and legal review ([ADR 0018](adr/0018-licence-and-output-grant.md)): a proposed
licence for specification prose, MPL-2.0 for reference code subject to dependency review, and
a separate optional output-grant clause for a future index. We have not established
contributor rights, the grant's effect or compatibility with buildingSMART contribution terms.

## Potential pilot participants

No public client or external tool has committed to a pilot. These groups illustrate possible
pilot participants:

| Participant | Could gain | Blocks |
|---|---|---|
| A manufacturer with ETIM MC data in a national feed | Rows as browser-viewable IFCX objects and IFC4 types without CAD authoring | ISO 16757, VDI 3805 and CADENAS tooling already serve building services; no native Revit or Archicad output |
| Bonsai/IfcOpenShell | A portable form for parameters kept next to stored geometry | A Rust evaluator for a Python-first tool until a standalone wheel ships |
| A content platform or national library | One neutral master instead of per-format maintenance | Per-format maintenance is their business |

An article-only change in a separately pinned catalog package leaves the definition pin and
the evaluation fingerprint unchanged; the changed package gets a new document digest.
Conformant exporters keep the catalog fields; nothing prevents a third party from stripping
them. In return the definition logic is public.

## Measurable outcomes

1. **Publishers.** At least 50 definitions from at least 3 publishers other than ifc-lite.
2. **Implementers.** At least one implementation not by ifc-lite contributors passes the
   catalog suite.
3. **Coverage.** Share of 20 ETIM MC classes chosen at M1b that v1.0 expresses without
   workarounds, by flex cases. Target 80%.
4. **Export acceptance.** Share of published definitions whose exports meet the
   [export acceptance bar](implementation.md#export-acceptance-bar). Target 100%.
5. **Author cost.** Median hours for 3 or more external authors to produce a conformant
   definition from an MC data sheet, against their current `.rfa` time.

## Strategic risks

The ordering is the author's judgment. We propose revisiting these risks at each milestone.

| # | Risk | Mitigation |
|---|---|---|
| 1 | Scope exceeds capacity: nine milestones, no calendar or staffing. | v1.0 announced alone; owner question 6. |
| 2 | ISO 16757, VDI 3805, CADENAS and ETIM MC tooling already serve building services. | M0 side-by-side comparison; liaison with the ISO working group; first classes weighed for less-covered domains. |
| 3 | No adopter beyond ifc-lite. | Standalone packages; invite an IfcOpenShell reviewer after owner clearance; outcomes 1 and 2. |
| 4 | No Revit or Archicad path; manufacturers keep `.rfa`. | Host exchange contract draft at M1b. |
| 5 | Licence and IPR undecided, so no group can review the text. | Owner questions 2 and 5 before circulation. |
| 6 | IFC5 adopts a different procedural vocabulary. | Versioned record schema behind one mapping; re-check at each IFC5 release. |
| 7 | Authors used to Revit flex constraints reject the no-solver model. | Datums tested in M2 by porting named families. |
| 8 | The standard is seen as ifc-lite's format. | Namespace and migration decided with buildingSMART; external implementer before any submission. |

## What we ask of buildingSMART now

One question for the IFCX group: is an optional, namespaced extension that carries a
parametric definition next to stored geometry the right boundary, and who owns schema
registration for such extensions?

## Evidence gate

We seek informal input on the carrier now. A formal submission (M6) would follow only when
outcomes 1 and 2 are met and a demo shows an ETIM MC row becoming an IFCX instance and an IFC4
export that opens with correct types in Revit and Archicad.

## Questions for the owner

(1) Room and sponsor in buildingSMART. (2) Specification licence and IPR route. (3) The three
first ETIM MC classes for M1b. (4) Who writes the second TypeScript evaluator. (5) Who reviews
the output grant and disclaimer legally, and by when. (6) Staffing and calendar for M0 to
M1d. (7) Accept, change or cut each draft ADR and the release cut before any external
circulation.
