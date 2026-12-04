# What was run

No person or organisation outside the project has reviewed this work.

## Checks anyone can rerun from this folder

The scripts are in [examples/tools/](examples/tools/README.md), with the setup and every command.
Run from `examples/` with Node 22 or later. The current counts and outputs are in
[What was run](examples/README.md#what-was-run) in the examples README.

```sh
node tools/build.mjs . "$EXT/schemas" "$EXT/build.log"   # lower, evaluate flex cases, bake, write
node tools/verify.mjs catalog-products.ifcx              # recompute digests, paths and hashes
node tools/verify.mjs casement-in-wall.ifcx
node tools/selftest.mjs .                                # mutation cases that must be caught
```

- `build.mjs` lowers every source definition, runs the flex cases of the v1.0 and v1.1 examples
  bit-exact with the example scalar evaluator, and regenerates the files; a second run matches
  the committed files byte for byte.
- `verify.mjs` recomputes every digest, baked path and hash in one IFCX file from that file
  alone ([what it checks](examples/tools/README.md#what-verifymjs-checks)).
- `selftest.mjs` is the only check of the example lowering.

Two further checks need an external checkout, with commands in the tools README: the IFC5
reference validator ([reference validator](examples/tools/README.md#reference-validator)) and
the ifc-lite IFCX parser ([ifc-lite parser](examples/tools/README.md#ifc-lite-parser)).

## Checks that ran but whose code is not in this folder

None of these programs or outputs is published, and none is an outside review.

- **Reference validator.** Both example IFCX files load in the public IFC5 reference validator
  (buildingSMART/IFC5-development) with 0 errors, and federate in either order. The scripts are
  in this folder; the validator needs an external checkout.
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
