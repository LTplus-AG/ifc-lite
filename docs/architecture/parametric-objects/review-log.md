# What was run

No person or organisation outside the project has reviewed this work.

## Checks anyone can rerun from this folder

The scripts, their setup and every command are in [examples/tools/](examples/tools/README.md).
Each step, with its current counts and outputs, is in
[What was run](examples/README.md#what-was-run) in the examples README. One of them needs a
checkout of the public IFC5 reference validator (buildingSMART/IFC5-development): both example
IFCX files load in it with 0 errors, and federate in either order.

## Checks that ran but whose code is not in this folder

None of these programs or outputs is published, and none is an outside review.

- **A second program written from the spec sketch alone.** Its author did not read the example
  tools. It reproduced every embedded document, pin, hash, baked path and all flex cases. In its
  latest run it regenerated the elbow, handle and clearance meshes element by element. The basin
  body matched only after choosing a ring order the text did not state; the sketch now states it.
- **IFC export.** A script following the [export mapping](export-ifc4.md) exported the catalog
  example as IFC4 and IFC4X3_ADD2; IfcOpenShell 0.8.2 validation reported 0 issues for both.

## Not run

- No ifcx-param evaluator exists, so nothing has been checked against one.
- No conformance suite exists.
- wasm32 determinism: no example value has been computed on wasm32 and compared with a native
  run.
- The casement example has not been exported to IFC.
- The buildingSMART validation service has not been run on any export.
- The ifc-lite parser check has not been rerun since the examples last changed.
