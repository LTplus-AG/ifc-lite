---
"@ifc-lite/parser": patch
"@ifc-lite/ids": patch
"@ifc-lite/export": patch
"@ifc-lite/cli": patch
"@ifc-lite/wasm": patch
---

Files declaring an IFC 4.4 draft schema (`IFC4X4_DEV_*`, `IFC4X4_PREVIEW_*`)
now read as IFC4X3, the family 4.4 extends, instead of IFC4. TS and Rust share
the rule and its parity vectors. The parser reports a `schema:` diagnostic for
such files (a warning in the CLI), and re-export without conversion keeps the
original `FILE_SCHEMA` token. An IDS `ifcVersion` spelled that way maps the
same way. `schemaFromIdentifier` is now exported from `@ifc-lite/parser`.
