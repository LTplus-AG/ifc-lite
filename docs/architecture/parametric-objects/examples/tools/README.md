# Example tools

Scripts that generate and check the [examples](../README.md). They implement the
[spec sketch](../../spec-sketch.md) only as far as the examples need: a provisional lowering,
a small scalar evaluator using JavaScript's `Math`, and an illustrative mesh bake. They are not
the reference evaluator. Licence: MPL-2.0, as the rest of the repository.

| File | Purpose |
|---|---|
| `lib.mjs` | RFC 8785 canonical JSON, SHA-256, UUIDv5, lowering, evaluation projections, hashes, the scalar evaluator, flex cases, mesh helpers. |
| `build.mjs` | Lowers every source definition, writes the canonical packages and handle, bakes meshes, writes both IFCX files. |
| `verify.mjs` | Recomputes every digest, path and hash in one IFCX file from that file alone. |
| `check-bsi.ts` | Reference validator, single-file load with schema validation on, nothing fetched. |
| `check-bsi-stack.ts` | Reference validator through the layer stack builder; fetches the imported schemas. |
| `check-ifclite.mjs` | ifc-lite `parseIfcx`: entities, `DefinesByType` links, meshes. |

## Usage

Node 22 or later. Run from `examples/`.

```sh
# Generation needs the stock schemas ifc@v5a, prop@v5a and usd@v1 as files in one directory,
# named ifc@v5a.ifcx, prop@v5a.ifcx and usd@v1.ifcx (fetched once from https://ifcx.dev).
node tools/build.mjs . <schema dir> <log file>

# Offline recomputation.
node tools/verify.mjs catalog-products.ifcx
node tools/verify.mjs casement-in-wall.ifcx
```

### Reference validator

Needs a checkout of buildingSMART/IFC5-development. The recorded run used commit 1a63082.

```sh
git clone https://github.com/buildingSMART/IFC5-development
git -C IFC5-development checkout 1a63082
IFC5_DEV=$PWD/IFC5-development npx --yes tsx tools/check-bsi.ts catalog-products.ifcx
IFC5_DEV=$PWD/IFC5-development npx --yes tsx tools/check-bsi-stack.ts catalog-products.ifcx  # network
```

`check-bsi.ts` reports every schema error: on each failure it drops the offending attribute and
loads again.

### ifc-lite parser

Needs a built `packages/ifcx` from an ifc-lite checkout (`pnpm install` and
`pnpm --filter @ifc-lite/ifcx build` at the repository root).

```sh
IFCX_DIST=<repo>/packages/ifcx/dist node tools/check-ifclite.mjs catalog-products.ifcx
```
