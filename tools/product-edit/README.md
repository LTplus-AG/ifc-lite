# Paired silencer development study

Open the generated `silencers.ifcx` in the development viewer. Select either silencer. In Properties, try five splitters, two for a warning and ten for a refusal. Apply changes the session. Save committed IFCX downloads the last committed pair. Undo edit restores the preceding composition in this session. A saved snapshot opens without the development adapter.

The fixture is synthetic. `original.json` comes from ifcx-param docs/examples/splitter-silencer.json at `ecbb2f3b5c5f7cbc4f889dd7ea3382d9ffa5c822`, before its ports gained a `height`. The adapter derives a separate local definition with instance-scoped splitter count. The original is used to reject occurrence overrides. Shared dimensions and catalog data are on the type. Mass and article are derived readouts. They have no persisted IFC property mapping in this experiment.

## Reproduce

The isolated Cargo workspace pins upstream ifcx-param at `1d9439f13fff591c62bc37104038de42d1877a46`, the 0.5.0 release, for the examples the published crate leaves out. Cargo fetches the source on the first build. The comparison reads the examples from that same checkout. Install the project prerequisites and use Node 24, wasm-bindgen CLI 0.2.129, Chrome and Python 3. Run from the IFC-Lite root with OUT pointing at a scratch directory. No remote resolver is needed for model data.

```sh
pnpm install --frozen-lockfile
pnpm build:wasm
pnpm build --filter=@ifc-lite/ifcx
bash tools/product-edit/build.sh
node --import tsx tools/product-edit/prove-startup.mjs
node_modules/.bin/tsx tools/product-edit/prove.mts "$OUT"
node tools/product-edit/compare.mjs "$OUT"
python3 tools/product-edit/section.py "$OUT"
node tools/product-edit/viewer.mjs "$OUT"
```

The last test owns a temporary local development server and Chrome session. It closes both on exit. It selects occurrences through the viewer store and drives the actual panel and file input. It verifies download bytes, reopening, isolation, cancellation, rejection, Undo and rollback after an injected reset. It also checks recovery after a real overlay parse failure and keeps recovery downloads available across panel changes until discarded or the tab closes. For manual use, start the normal development viewer with `pnpm dev`.

The precalculated schema descriptors in apps/viewer/src/lib/product/schemas.json can be regenerated with `node tools/product-edit/schemas.mjs` using the three stock schema files listed in ifcx-param docs/examples/tools/README.md under ~/.cache/ifcx-param/schemas. The script checks their digests.

## Boundaries

The local worker accepts only the exact generated base or snapshot plus at most 31 matching edits. It reconstructs and compares each layer before authorizing a write. Reformatting, additional unrelated edits and unsupported model federation disable the pilot. The development build leaves the released evaluator and production UI unchanged. The pilot uses the canonical loader for installation and restoration, a separate local worker for the carrier API and the existing IFC-Lite kernel for baking.

The exchange proof compares native and Wasm builds of the same source, the example JavaScript scalar evaluator, the IFC-Lite parser without evaluation and an independent triangle section measurement. It is not a general conformance or performance suite. The original type-scoped fixture and illegal overlay are negative inputs. Never use them as a valid edit pair.
