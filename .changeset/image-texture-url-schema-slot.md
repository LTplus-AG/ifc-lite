---
"@ifc-lite/codegen": patch
---

The Rust slot generator now reads a `moves` section in `schemas/attribute-renames.json`. Each row in it gives an older spelling of an attribute that sits at a different position in that release. Both spellings share one `SchemaSlot` that resolves per schema. This replaces the `omit` list. `IfcImageTexture::URL_REFERENCE` is now `SchemaSlot([4, 5, 5, 5, 5])` instead of `Slot(5)`, because IFC2X3 stores `UrlReference` at 4. Read through the old `Slot(5)`, an IFC2X3 record has no value there (#13678). No runtime reader used that slot. A `moves` row whose spellings never change position fails generation.
