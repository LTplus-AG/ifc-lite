# Paired silencer development study

The fixture is synthetic. `original.json` comes from ifcx-param docs/examples/splitter-silencer.json at the revision below. The adapter derives a separate local definition with instance-scoped splitter count. The original is used to reject occurrence overrides. Shared dimensions and catalog data are on the type. Mass and article are derived readouts. They have no persisted IFC property mapping in this experiment.

## Reproduce

Build the isolated development adapter from the IFC-Lite root with Rust, the wasm32-unknown-unknown target and wasm-bindgen CLI 0.2.129. Cargo fetches ifcx-param at ecbb2f3b5c5f7cbc4f889dd7ea3382d9ffa5c822. Generated bindings stay local.

```sh
bash tools/product-edit/build.sh
echo '{"describe":true}' | tools/product-edit/target/debug/product-edit
```
