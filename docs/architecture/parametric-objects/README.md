# ifcx-param: parametric objects for IFCX (proposed)

Status: proposed, December 2026. Owner: Louis Trümpler.

`ifcx-param` is an open format for parametric building objects: doors, windows, fittings,
walls, railings, stairs, curtain walls. It is carried as an optional IFCX extension under
the publisher prefix `ifclite::param::`, to be renamed if buildingSMART adopts it, and is
implemented first in ifc-lite. It is not a Revit family clone. It keeps what worked across
Revit, Archicad GDL, Allplan PythonParts, BricsCAD, CATIA, Onshape FeatureScript and ETIM MC,
and drops what failed.

## One-paragraph summary

A definition declares typed, unit-aware inputs with stable ids, variant tables, a total
expression language with a strict error model, datums for placing geometry without a solver,
and a graph of geometry operations (including nested definitions, child elements, materials
and authored 2D symbols) that emit IFCX procedural records. No constraint solver and no
executable code are needed to evaluate it, and a normative resource profile bounds what
evaluation may cost. Every placed instance also stores its evaluated geometry with an
`inputsHash`, a `sourceHash` and an `outputDigest`, so any IFCX reader can display it and
detect stale geometry without an evaluator. Types and instances use IFCX `inherits`; every
parameter is its own attribute, typed by a schema generated per definition. Instances pin
`definition@version + digest`; definitions resolve offline-first by digest and upgrades run
declarative migrations. A Rust reference evaluator and an independent TypeScript evaluator
are both checked against a shared suite, bit-exact down to procedural records.

## Documents

| Document | Purpose |
|---|---|
| [plan.md](plan.md) | Goals, architecture (modules and seams), milestones M0 to M6, performance budget, risks, owner questions |
| [spec-sketch.md](spec-sketch.md) | Draft data shapes with a worked window example |
| [adr/](adr/README.md) | 29 architecture decision records (MADR 4) |
| [hillclimb.md](hillclimb.md) | Review rounds: charter, findings, rulings |
| [research/](research/) | Seven source reports the decisions are based on |

## Research reports

1. [Revit families](research/01-revit-families.md)
2. [Archicad GDL, PARAM-O, Allplan PythonParts](research/02-gdl-pythonparts.md)
3. [BricsCAD parametric components, AutoCAD dynamic blocks](research/03-bricscad-autocad.md)
4. [CATIA, mechanical CAD and code-CAD](research/04-catia-mcad-codecad.md)
5. [IFC5/IFCX and earlier parametrics in IFC](research/05-ifcx-ifc-parametrics.md)
6. [ifc-lite today and where a runtime plugs in](research/06-ifclite-seams.md)
7. [Content ecosystems and evaluation runtimes](research/07-ecosystem-runtime.md)

The reports were written from public sources. Claims they could not source are marked
unverified in place.
