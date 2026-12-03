# ifcx-param: parametric objects for IFCX (proposed)

Status: proposed, December 2026. Owner: Louis Trümpler.

`ifcx-param` is an open format for parametric building objects: doors, windows, fittings,
walls, railings, stairs, curtain walls. It is carried as an optional IFCX extension
namespace (`ifcx::param`) and implemented first in ifc-lite. It is not a Revit family
clone. It keeps what worked across Revit, Archicad GDL, Allplan PythonParts, BricsCAD,
CATIA, Onshape FeatureScript and ETIM MC, and drops what failed.

## One-paragraph summary

A definition declares typed, unit-aware inputs, variant tables, a total expression
language, and a graph of geometry operations that emit IFCX procedural geometry records.
No constraint solver and no executable code are needed to evaluate it. Every placed
instance also stores its evaluated geometry with a `sourceHash`, so any IFCX reader
can display it without an evaluator. Types and instances use IFCX `inherits`; every
parameter is its own attribute so instances override one value at a time. Instances pin
`definition@version + digest`; upgrades are explicit and run declarative migrations. A
Rust reference evaluator and an independent TypeScript evaluator are both checked
against a shared conformance suite.

## Documents

| Document | Purpose |
|---|---|
| [plan.md](plan.md) | Goals, architecture (modules and seams), milestones, risks |
| [spec-sketch.md](spec-sketch.md) | Draft data shapes with a worked window example |
| [adr/](adr/README.md) | Architecture decision records (MADR 4) |
| [hillclimb.md](hillclimb.md) | Independent review rounds against the plan |
| [research/](research/) | Seven source reports the decisions are based on |

## Research reports

1. [Revit families](research/01-revit-families.md)
2. [Archicad GDL, PARAM-O, Allplan PythonParts](research/02-gdl-pythonparts.md)
3. [BricsCAD parametric components, AutoCAD dynamic blocks](research/03-bricscad-autocad.md)
4. [CATIA, mechanical CAD and code-CAD](research/04-catia-mcad-codecad.md)
5. [IFC5/IFCX and earlier parametrics in IFC](research/05-ifcx-ifc-parametrics.md) (public-safe edition)
6. [ifc-lite today and where a runtime plugs in](research/06-ifclite-seams.md)
7. [Content ecosystems and evaluation runtimes](research/07-ecosystem-runtime.md)

The reports were written by research agents from public sources. Claims they could not
source are marked unverified in place.
