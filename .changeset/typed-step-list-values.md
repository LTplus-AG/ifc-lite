---
"@ifc-lite/export": patch
---

The TypeScript STEP exporter now keeps homogeneous compatible numeric and boolean property lists typed (`IfcReal` for undeclared numeric lists, `IfcBoolean` for boolean lists, or a compatible declared type such as `IfcInteger` or a length measure with its unit). Lists with mixed value kinds or a declared type unavailable in or incompatible with the target schema (such as fractional numbers declared `IfcInteger`) fall back to strings. In IFC4 and IFC4X3 `IfcLabel` has a 255-character limit (in IFC2X3 `IfcLabel` is unbounded, so an explicit `IfcLabel` over 255 characters stays `IfcLabel`, and valid unbounded declarations stay intact); undeclared string lists and string fallbacks use `IfcText` for the whole list when any member exceeds 255 characters. In a single direct `StepExporter` pass, repeated fallback warnings appear once per property name in `stats.warnings` and stay linked to each generated property record in `stats.recordWarnings`.
