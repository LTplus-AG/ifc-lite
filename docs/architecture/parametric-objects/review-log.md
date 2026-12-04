# What was run

No person or organisation outside the project has reviewed this work.

## Checks anyone can rerun from this folder

The scripts, their setup and every command are in [examples/tools/](examples/tools/README.md).
Each step, with its current counts and outputs, is in
[What was run](examples/README.md#what-was-run) in the examples README. One of them needs a
checkout of the public IFC5 reference validator (buildingSMART/IFC5-development).

What these checks show:

- The build and the check script share code, so a passing check shows that the files are
  self-consistent, not that they follow the sketch. Every digest is illustrative and will change.
- The reference validator checks attribute values against schemas only. It says nothing about
  parametric meaning.

## Checks that ran but whose code is not in this folder

None of these programs or outputs is published, and none is an outside review.

- **A second program written from the spec sketch.** Its author did not read the example tools.
  It reproduced every embedded document, pin, hash, baked path and all flex cases, and in its
  latest run every stored mesh point for point. Earlier runs needed two choices the text did not
  state: a ring order and the stored form of the visibility attribute. The sketch states them
  now. This is the cross-check of the example tools against the text. It shows agreement with
  their illustrative values, not conformance: no specification or suite exists to conform to.
- **IFC export.** A script following the [export mapping](export-ifc4.md) exported the catalog
  example as IFC4 and IFC4X3_ADD2; IfcOpenShell 0.8.2 validation reported 0 issues for both. The
  run covers one file, excludes the cases the export mapping lists, and follows rows most of
  which are still draft.

## Not run

- No conforming evaluator exists, so nothing has been checked against one.
- No conformance suite exists.
- wasm32: nothing has been run on wasm32.
- The casement example has not been exported to IFC.
- The buildingSMART validation service has not been run on any export.
- The ifc-lite parser check has not been rerun on the current casement file.
