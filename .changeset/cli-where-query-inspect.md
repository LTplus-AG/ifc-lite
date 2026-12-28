---
"@ifc-lite/cli": patch
---

Fix `--where` flag normalization/validation and leftmost operator parsing across `mutate`, `export`, `query`, `schedule`, and `analyze`, make `query --unique`, `--property-names`, and `--quantity-names` honor `--storey`/`--select`/`--where`, and disambiguate same-named buildings in `query --spatial` when no storeys exist.
