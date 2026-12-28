# ifcx-param vectors

Copies from [LTplus-AG/ifcx-param](https://github.com/LTplus-AG/ifcx-param), byte for byte except for `inputs-hash.json` and `ports.json`, which name their source themselves.

| File | Source | Commit |
|---|---|---|
| `catalog-products.ifcx` | `docs/examples/catalog-products.ifcx` | `1f3fcfebe7838f728e9a9895fda3b768915a5c3a` |
| `settable-attributes.json` | `spec/settable-attributes.json` | `bc78fcec6d9a3396bcc09537f93d28966566af5c` |

`ports.json` holds the port records of `spec/vectors/hashes.json` at `1f3fcfebe7838f728e9a9895fda3b768915a5c3a`.

## Licence

These are our own example files and test values from ifcx-param. A file, definition or data package that names a licence keeps it: in `catalog-products.ifcx`, the two definitions are Apache-2.0 and the two data packages are CC0-1.0. Everything else is [MPL-2.0](https://mozilla.org/MPL/2.0/).

One part is not ours. `catalog-products.ifcx` contains copies of nine schema entries, `bsi::ifc::*` and `usd::*`. ifcx-param took them from `ifc@v5a` and `prop@v5a` of buildingSMART and from `usd@v1` of OpenUSD, all published on ifcx.dev. The licence of these entries is unclear.
