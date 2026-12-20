---
"@ifc-lite/wasm": patch
---

Fail closed on unsupported explicit STEP export target schemas across `exportStep` / `exportMerged` and the underlying Rust `export_step*`, `export_step_with_log*`, `export_step_json`, and `export_merged*` entry points. Passing an unrecognized explicit target schema now returns an error before producing any output instead of falling back to `IFC4` (or silently ignoring the target on `IFC4` models). Implicit re-exports (`""` / `None`) continue to preserve the exact source `FILE_SCHEMA`, and supported schema families, standard `_ADD`/`_TC`/`_RC` revisions (including `IFC4X3_ADD2`), `IFC5`, and IFC 4.4 draft round-trip behavior are preserved.
