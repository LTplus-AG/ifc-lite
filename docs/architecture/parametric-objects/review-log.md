# What was run

No person or organisation outside the project has reviewed this work.

## Checks anyone can rerun from this folder

The scripts, their setup and every command are in [examples/tools/](examples/tools/README.md).
Each step, with its current counts and outputs, is in
[What was run](examples/README.md#what-was-run) in the examples README. One of them needs a
checkout of the public IFC5 reference validator (buildingSMART/IFC5-development).

The build and the check script share code, so a passing check shows that the files are
self-consistent, not that they follow the sketch. Every digest is illustrative and will change.

## Checks that ran but whose code is not in this folder

None of these programs or outputs is published, and none is an outside review.

- **A second program written from the spec sketch.** Its author did not read the example tools.
  It reproduced every embedded document, pin, hash, baked path and flex case, and every stored
  mesh the sketch gives rules for, point for point. It could not decide some error kinds from
  the text alone, for example a flex case with a rejected input and a charge that crosses both an
  instance limit and a per-file limit. The sketch states both now
  ([Flex cases](spec-sketch.md#flex-cases), [Resource limits](spec-sketch.md#resource-limits)).
  This is the cross-check of the example tools against the text. It shows agreement with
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
