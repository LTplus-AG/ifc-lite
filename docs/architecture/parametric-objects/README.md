# ifcx-param: parametric building products for IFCX

Author: Louis Trümpler, maintainer of ifc-lite (an open-source IFC toolkit). The decisions here
are my current position and open to comment. Status: draft, December 2026. "ifcx-param" is a
working title, not a buildingSMART name. No licence for the specification text has been chosen.

## What is proposed

A JSON format for parametric catalog products, such as a wall-hung basin or a pipe elbow. A
definition holds typed inputs with units, catalog tables of article rows, a formula language that
is not executable code, and geometry operations. It travels inside IFCX, the JSON encoding of
IFC5, next to precomputed meshes, so a tool that cannot evaluate it still shows the product. The
aim is that two conforming evaluators give bit-identical numbers; the maths library and test
suite that would show this are not yet specified.

ISO 16757 (in practice VDI 3805) already standardises most of this domain model for
building-services catalogues. ifcx-param aims to evaluate without executable code and to carry
its data in IFCX next to stored meshes. The [comparison](proposal.md#iso-16757-and-vdi-3805)
uses public previews of ISO 16757 only.

## What exists today

- [Examples](examples/README.md): definitions, data packages and two IFCX files, with scripts
  that build them and recompute every hash and path from the file alone. Build and check share
  code, so a passing check shows self-consistency only. Every digest is illustrative.
- A second program, written from the sketch without reading those scripts, reproduced the
  examples' documents, pins, hashes, baked paths and flex cases, and the meshes the sketch gives
  rules for ([what was run](review-log.md)). What the sketch leaves undecided is in
  [Annex C](spec-sketch.md#annex-c-open-items). The program is not published.
- Both IFCX files load in the IFC5 reference validator with 0 errors. It checks attribute
  values against schemas only, nothing about parametric meaning.
- No conforming evaluator, no conformance suite, no adopter, no outside review. The scripts'
  example evaluator covers a subset and does not conform.

## What I ask

Of the IFCX group, four questions about the carrier: how ifcx-param data sits in an IFCX file.
Stock schemas such as `prop@v5a` are buildingSMART's, with `bsi::` keys; a publisher key sits
under another organisation's prefix. Detail is in the [proposal](proposal.md#questions-for-the-ifcx-group).

1. **Merge precedence.** If two files in a federation inline different schemas for one key, is
   "the last layer wins" the intended rule?
2. **Publisher keys.** Should a property that `prop@v5a` lacks, such as a pipe elbow's nominal
   diameter, take a publisher key (`org.example::prop::NominalDiameter`) rather than a `bsi::` key?
3. **Procedural geometry.** Is procedural geometry (extrusion, revolution, boolean difference)
   planned for the IFC5 core schema?
4. **Extension prefix.** Should pilot files use a neutral prefix such as `ifcxparam::` instead of
   the provisional `ifclite::param::`?

Nothing else is asked yet: the spec sketch, ADRs and export mapping are background to these
questions.

Open, with no one asked yet: which buildingSMART group, if any, would host this work, and who
would pick the product classes for the first reference definitions (ETIM International, which
publishes the ETIM product classification, or another third party).

## How to comment

Open an issue at [LTplus-AG/ifc-lite](https://github.com/LTplus-AG/ifc-lite/issues), naming the
document and section.

## Documents

Read first: the [proposal](proposal.md), the [spec sketch](spec-sketch.md) (not yet a
specification, but it governs where documents differ; terms in its
[glossary](spec-sketch.md#glossary)), the [examples](examples/README.md) and the
[export mapping](export-ifc4.md). Background: the [decision records](adr/README.md),
[what was run](review-log.md), the [implementation plan for ifc-lite](implementation.md) and
research on [Revit](research/01-revit-families.md), [GDL](research/02-gdl-pythonparts.md),
[BricsCAD](research/03-bricscad-autocad.md), [CATIA](research/04-catia-mcad-codecad.md),
[IFC5](research/05-ifcx-ifc-parametrics.md), [ifc-lite](research/06-ifclite-seams.md),
[content ecosystems](research/07-ecosystem-runtime.md) and [ISO 16757](research/08-iso-16757-vdi-3805.md).

## Releases

One specification, released in stages. Each construct's release is in a Release column of the
[spec sketch](spec-sketch.md#releases).

| Release | Status | Covers |
|---|---|---|
| v1.0 catalog products | draft, most detail | Sizes, catalog tables, ports, clearance envelopes, nested definitions, stored geometry; IFC4 and IFC4.3 export planned |
| v1.1 hosted openings | direction; example files exist | Doors and windows that cut the wall they sit in, plan symbols, datums (named reference planes), child elements and mirrored copies |
| v1.2 layered and linear systems | direction | Walls and runs along a path, layer and profile sets, joins |
| v1.3 generative assemblies | direction | Railings, stairs and other products that repeat child elements |
