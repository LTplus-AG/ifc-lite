# ifcx-param: parametric building products for IFCX

Status: proposal draft, December 2026. The specification text is not yet licensed for reuse
([ADR 0018](adr/0018-licence-and-output-grant.md)). Author and owner: Louis Trümpler, who
maintains ifc-lite. Design only. Every decision record is a draft awaiting the owner
([ADRs](adr/README.md)); open questions are [below](#questions-for-the-owner).

A manufacturer publishes one wall-hung basin as a single definition: typed widths, depths and
waste outlet, a catalog of article rows, and the rules that turn a row into a shape, ports and
clearance boxes. Any tool that implements those rules can flex the basin from an IFCX file,
and a tool that does not still shows the mesh stored beside the definition.

ifcx-param proposes a way for two tools to exchange the dimensions and shape rules of the
same catalog product. A definition is one JSON document: typed inputs with units, variant
tables, an expression language with load-time cost checks, and a list of geometry
operations. The draft excludes embedded scripts and constraint solving from exchange; it
proposes exact agreement on scalar results, checked by public test cases.

Definitions travel inside IFCX as an optional extension under a provisional publisher prefix,
`ifclite::param::`. Both illustrative IFCX files passed the pinned IFCX alpha validator's
single-file schema check. ifc-lite extracted their meshes but did not resolve the basin and
elbow type links ([what was run](examples/README.md#what-was-run)). An unrelated reader has
not yet tested display and composition.

ISO 16757, used in practice mainly as VDI 3805, already standardises most of this domain
model for building-services catalogues. ifcx-param differs in evaluation without executable
code, an open conformance suite with public examples, and carriage in IFCX with stored
geometry ([comparison](proposal.md#iso-16757-and-vdi-3805)).

There is no reference or conforming evaluator. The example tools evaluate a limited subset.

## The questions for the IFCX group

Three questions on the carrier: schema merge precedence, publisher keys for properties the
stock schemas lack, and
whether solid records belong upstream in IFC5 PR #93
([the ask and the evidence gate](proposal.md#what-we-ask-of-buildingsmart-now)).

## Documents

| Document | For | Contents |
|---|---|---|
| [proposal.md](proposal.md) | standards readers | Problem, scope, design on one page, relation to IFC5, bSDD, IDS, ISO 23387, ETIM MC and ISO 16757; conformance, licence, outcomes, risks, the ask |
| [spec-sketch.md](spec-sketch.md) | implementers | Glossary, data shapes, lowering, hashes, limits, worked examples |
| [adr/](adr/README.md) | reviewers | 18 decisions for the standard and 3 for ifc-lite, MADR 4 |
| [examples/](examples/README.md) | implementers | Definitions, data packages, two IFCX files, the scripts that generate and check them |
| [export-ifc4.md](export-ifc4.md) | implementers | IFC4 and IFC4.3 export mapping for a baked-only exporter, one rule per row |
| [implementation.md](implementation.md) | ifc-lite contributors | Modules, seams, code paths, milestones M0 to M6, first pull requests, risks |
| [review-log.md](review-log.md) | everyone | Change log per round: what was examined, what ran, what changed |
| research/ | background | Eight source reports: [Revit](research/01-revit-families.md), [GDL](research/02-gdl-pythonparts.md), [BricsCAD](research/03-bricscad-autocad.md), [CATIA](research/04-catia-mcad-codecad.md), [IFC5](research/05-ifcx-ifc-parametrics.md), [ifc-lite](research/06-ifclite-seams.md), [content ecosystems](research/07-ecosystem-runtime.md), [ISO 16757 and VDI 3805](research/08-iso-16757-vdi-3805.md) |

## Releases

One specification, released in stages. Each release has its own conformance suite subset.

| Release | Scope | Milestones |
|---|---|---|
| **v1.0** catalog products | Definitions, typed and optional values, tables and data packages, `lookup`, classification, ports, envelopes, materials, nested `use`, `element`, `repeat` that produces no child elements, geometric types, `handedness` context, hashes, stored geometry, resolution, resource profile, IFC4 and IFC4.3 export | M0, M0.5, M1a to M1d |
| v1.1 hosted openings | Host context, outputs, voids, `BodyBase`/`Body` cutting, keyed `repeat` producing shared-use children, view cut, authored 2D, datums, anchor bindings between objects | M2 |
| v1.2 layered and linear systems | Paths, lambdas with `range` and `map`, layer sets, profile sets, joins and clips (design direction only) | M3 |
| v1.3 generative assemblies | `repeat` over `element`, frame datums from expressions (design direction only) | M4 |

Distribution work (static index, yanks, upgrade tool, signing, IFC2x3 export) is M5, after
v1.0. The release cut is a draft for the owner.

## Questions for the owner

1. Room and sponsor in buildingSMART.
2. Specification licence and IPR route.
3. The three first ETIM MC classes for M1b.
4. Who writes the second TypeScript evaluator.
5. Who reviews the output grant and disclaimer legally, and by when.
6. Staffing and calendar for M0 to M1d.
7. Accept, change or cut each draft ADR and the release cut before any external circulation.
8. Whether pilot files use a neutral prefix such as `ifcxparam::` instead of `ifclite::param::`.
9. A round `cutOut` envelope in v1.0 as a bridge to the v1.1 void, or recessed products wait:
   earlier coverage against a construct v1.1 replaces.
10. Whether evaluation may read catalog property columns and use real-exponent `pow`: richer
    products against a smaller hashed input and a simpler numeric core.
11. Whether an optional accessory can carry its own article and GTIN: complete orders against
    a more complex catalog model.
12. Allowed-value lists and segmented steps on length inputs: real catalogue ranges against
    more input forms to specify and test.
13. Electrical port fields beyond a free-text nominal size: connectable cable data against a
    larger port schema to agree with ETIM.
14. Which language id preview examples of later releases declare: runnable previews against
    files that claim a release not yet specified.
