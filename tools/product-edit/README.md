# Paired silencer development study


The fixture is synthetic. `original.json` comes from ifcx-param docs/examples/splitter-silencer.json at the revision below. The adapter derives a separate local definition with instance-scoped splitter count. The original is used to reject occurrence overrides. Shared dimensions and catalog data are on the type. Mass and article are derived readouts. They have no persisted IFC property mapping in this experiment.

## Reproduce

The isolated Cargo workspace pins upstream ifcx-param at `ecbb2f3b5c5f7cbc4f889dd7ea3382d9ffa5c822` for the carrier API. Cargo fetches the source on the first build. The comparison reads the examples from that same checkout. Install the project prerequisites and use Node 24, wasm-bindgen CLI 0.2.129, Chrome and Python 3. Run from the IFC-Lite root with OUT pointing at a scratch directory. No remote resolver is needed for model data.

```sh
pnpm install --frozen-lockfile
pnpm build:wasm
pnpm build --filter=@ifc-lite/ifcx
bash tools/product-edit/build.sh
node_modules/.bin/tsx tools/product-edit/prove.mts "$OUT"
node tools/product-edit/compare.mjs "$OUT"
python3 tools/product-edit/section.py "$OUT"
```


The precalculated schema descriptors in apps/viewer/src/lib/product/schemas.json can be regenerated with `node tools/product-edit/schemas.mjs` using the three stock schema files listed in ifcx-param docs/examples/tools/README.md under ~/.cache/ifcx-param/schemas. The script checks their digests.

## Boundaries


The exchange proof compares native and Wasm builds of the same source, the example JavaScript scalar evaluator, the IFC-Lite parser without evaluation and an independent triangle section measurement. It is not a general conformance or performance suite. The original type-scoped fixture and illegal overlay are negative inputs. Never use them as a valid edit pair.
