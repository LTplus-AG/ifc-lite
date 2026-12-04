# ifcx-param: parametric building products for IFCX

Author: Louis Trümpler, maintainer of ifc-lite (an open-source IFC toolkit). The decisions here
are my current position and open to comment. Status: draft, December 2026. Licence for the
specification text: to be set before wider circulation.

## What is proposed

A JSON format for parametric catalog products, such as a wall-hung basin or a pipe elbow. One
definition holds typed inputs with units, article tables, a formula language that is not
executable code, and a list of geometry operations. It travels inside IFCX, the JSON encoding of
IFC5, next to precomputed meshes, so a tool without an evaluator still shows the product and a
tool with one can change its size. The aim is that two evaluators give bit-identical numbers;
the maths library and the test suite that would show this are not yet specified.

ISO 16757 (in practice VDI 3805) already standardises most of this domain model for
building-services catalogues. ifcx-param differs in evaluation without executable code,
carriage in IFCX with stored geometry, and a planned open conformance suite; public examples
exist today ([comparison](proposal.md#iso-16757-and-vdi-3805)).

## What exists today

- [Examples](examples/README.md): definitions, data packages and two IFCX files, with the
  scripts that generate them and recompute every hash and path from the file alone. Both files
  load in the public IFC5 reference validator with no errors. Check counts are in the
  examples README.
- No evaluator, no conformance suite, no adopter and no outside review. The example scripts
  evaluate only a subset.

## What I ask

Of the IFCX group, three carrier questions, each with detail in the
[proposal](proposal.md#questions-for-the-ifcx-group):

1. When two schemas in a federated file define one key, the reference validator keeps the last one.
   Is that merge precedence intended?
2. A property the stock schemas lack, such as a pipe elbow's nominal diameter, takes a
   publisher key rather than a `bsi::` key. Is that the intended route, and how would such a
   property enter the stock schemas?
3. Would the group consider procedural solid and boolean records for the core schema? If not,
   ifcx-param keeps its own record schema.

More broadly: a room and a sponsor in buildingSMART for this work, and an ETIM or other third
party to pick the product classes the first reference definitions should cover.

## How to comment

Comments are welcome through issues on this repository, on any part of any document.

## Documents

Read first: the [proposal](proposal.md), the [spec sketch](spec-sketch.md) (which governs
where documents differ), the [examples](examples/README.md) and the
[export mapping](export-ifc4.md).

Background: the [decision records](adr/README.md), [what was run](review-log.md), the
[implementation plan for ifc-lite](implementation.md) and research reports on
[Revit](research/01-revit-families.md), [GDL](research/02-gdl-pythonparts.md),
[BricsCAD](research/03-bricscad-autocad.md), [CATIA](research/04-catia-mcad-codecad.md),
[IFC5](research/05-ifcx-ifc-parametrics.md), [ifc-lite](research/06-ifclite-seams.md),
[content ecosystems](research/07-ecosystem-runtime.md) and
[ISO 16757](research/08-iso-16757-vdi-3805.md).

## Releases

One specification, released in stages. Only v1.0 is worked out in detail; later rows are direction.
Each construct's release is in a Release column of the [spec sketch](spec-sketch.md#releases).

| Release | Covers |
|---|---|
| v1.0 catalog products | Sizes, article tables, ports, clearance boxes, nested parts, stored geometry, IFC4 export |
| v1.1 hosted openings | Doors and windows that cut the wall they sit in, plan symbols, reference planes |
| v1.2 layered and linear systems | Walls and runs along a path, layer and profile sets, joins |
| v1.3 generative assemblies | Railings, stairs and other products that generate child elements |
