# What was run

No person or organisation outside the project has reviewed this work.

## Checks anyone can rerun from this folder

The scripts and commands are in [examples/tools/](examples/tools/README.md), and each step with
its outputs is in [What was run](examples/README.md#what-was-run). One step needs a checkout of
the public IFC5 reference validator (buildingSMART/IFC5-development).

The build and the check script share code, so a passing check shows that the files are
self-consistent, not that they follow the sketch. Every digest is illustrative and will change.

## Checks that ran but whose code is not in this folder

The code and outputs of these runs are not published, and none is an outside review.

- **A second program written from the spec sketch.** Its author did not read the example tools.
  It reproduced the embedded documents, pins, hashes, baked paths and the v1.0 flex cases. It
  reproduced the meshes only where the sketch gives a rule; those rules describe what the example
  scripts write, so mesh agreement is weak evidence. It used the platform maths library, so
  trigonometry is not pinned. Agreement with illustrative values is not conformance: no
  specification or suite exists to conform to.
- **IFC export.** A script following the [export mapping](export-ifc4.md) exported the catalog
  example as IFC4 and IFC4X3_ADD2; IfcOpenShell 0.8.2 validation reported 0 issues for both. The
  run covers one file, excludes the cases the export mapping lists, predates rows added since,
  and follows rows most of which are still draft.
- **ifc-lite parser.** Beyond the `check-ifclite.mjs` run in
  [examples/README.md](examples/README.md), a further run of ifc-lite's IFCX parser read both
  files with no warnings and gave the same result with the two files loaded in either order.
  That run predates the move to the `ifcxparam::` prefix, when the parser skipped the keys as
  `ifclite::` keys. With `ifcxparam::` keys it turns them into property sets
  ([implementation plan](implementation.md#type-nodes-and-properties-in-ifc-lite)).

## Not run

- No conforming evaluator or conformance suite exists, so nothing has been checked against one.
- wasm32: nothing has been run on wasm32.
- The casement example has not been exported to IFC.
- The buildingSMART validation service has not been run on any export.
