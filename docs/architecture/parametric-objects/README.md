# ifcx-param: parametric building products for IFCX

Author: Louis Trümpler, maintainer of ifc-lite (an open-source IFC toolkit). The decisions here
are my current position and open to comment. Status: draft, December 2026. "ifcx-param" is a
working title, not a buildingSMART name. No licence for the specification text has been chosen.

## What is proposed

A JSON format for parametric catalog products, such as a wall-hung basin or a pipe elbow. A
definition holds typed inputs with units, catalog tables, a formula language that is not
executable code, and geometry operations. It travels inside IFCX, the JSON encoding of IFC5, next
to precomputed meshes that a tool without an evaluator still shows. Two conforming evaluators
should give bit-identical numbers; the maths library and test suite for that are not specified.

ISO 16757 (in practice VDI 3805) already standardises most of this domain model for
building-services catalogues; ifcx-param is designed to evaluate without executable code and
carries its data in IFCX. The [comparison](proposal.md#iso-16757-and-vdi-3805) uses public
previews, tables of contents and papers only.

## What exists today

- [Examples](examples/README.md): definitions, data packages and two IFCX files, with scripts
  that build them and recompute every hash and path from the file alone. Build and check share
  code, so a pass shows self-consistency only; every digest is illustrative.
- A second program, written from the sketch alone and not published, reproduced the embedded
  documents, pins (a definition's id, version and digest), hashes, stored-mesh paths and the v1.0
  flex cases (stored inputs with expected results). Its mesh agreement is weak evidence and its
  trigonometry was not pinned ([what was run](review-log.md)).
- Both IFCX files load in the IFC5 reference validator with 0 errors; it checks attribute values
  against schemas only.
- No conforming evaluator, no conformance suite, no adopter, no outside review. The scripts'
  example evaluator covers a subset and does not conform.

## What I ask

Four questions for the IFCX group about how ifcx-param data sits in an IFCX file. Stock schemas
are those buildingSMART publishes, such as `prop@v5a`, with `bsi::` keys; a publisher key uses
another organisation's prefix.

1. **Merge precedence.** If two files in a federation inline different schemas for one key, is
   "the last layer wins" the intended rule?
   By my reading of the reference validator's code at 1a63082, the last layer wins; I have not
   run that case. This extension's own schemas are identical in every file, so only stock or
   publisher keys can clash. If that is not the intended rule, I would make two schemas for one
   key in a file bundle a validation error.
2. **Publisher keys.** Should a property that `prop@v5a` lacks, such as a pipe elbow's nominal
   diameter, take a publisher key (`org.example::prop::NominalDiameter`) rather than a `bsi::` key?
   The sketch assumes yes, but the v1.2 and v1.3 example drafts still put such properties under
   `bsi::` keys. The open part is how such a property later enters the stock schemas.
   If no, I would use the key the group names.
3. **Procedural geometry.** Is procedural geometry (extrusion, revolution, boolean difference)
   planned for the IFC5 core schema?
   If yes, I would map ifcx-param's records onto it. If no, ifcx-param keeps its own optional
   record schema.
4. **Extension prefix.** Should pilot files use a neutral prefix such as `ifcxparam::` instead of
   the provisional `ifclite::param::`?
   If no, pilot files keep `ifclite::param::` until buildingSMART decides the namespace. Every
   value key carries the prefix, so a later rename touches every pilot file. I do not know whether
   IFCX plans a prefix registry.

Nothing else is asked yet. Open, with no one asked: which buildingSMART group, if any, would
host this work, and who would pick the first product classes (ETIM International or another
third party).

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

One specification, released in stages; the [spec sketch](spec-sketch.md#releases) gives each
construct's release.

| Release | Status | Covers |
|---|---|---|
| v1.0 catalog products | draft, most detail | Sizes, catalog tables, ports, clearance envelopes, nested definitions, stored geometry; IFC4 and IFC4.3 export planned |
| v1.1 hosted openings | direction; example files exist | Doors and windows that cut the wall they sit in, plan symbols, datums (named reference planes), child elements and mirrored copies |
| v1.2 layered and linear systems | direction | Walls and runs along a path, layer and profile sets, joins |
| v1.3 generative assemblies | direction | Railings, stairs and other products that repeat child elements |
