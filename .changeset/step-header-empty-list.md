---
"@ifc-lite/data": patch
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Exported IFC files keep a valid header when the source file had an empty author or organization list. The list is now written as `('')` instead of `()`, which the STEP standard does not allow. The Rust exporter also no longer writes an empty time stamp when the source has none or when models are merged; it writes `1970-01-01T00:00:00`, the value the exports from IFCX already use for an unknown time. Exports that keep the source text (`preserveSource`) still keep its header lists.
