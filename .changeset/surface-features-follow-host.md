---
"@ifc-lite/export": patch
---

Keep surface features with their host in partial exports. A visible-only IFC export and a subset (`ifc-lite extract-entities`, the MCP `model_extract` tool) did not know `IfcRelAdheresToElement` of IFC4X3. An isolated or selected element now brings its surface features into the file, unless a feature is hidden itself, and a hidden element no longer leaves its features behind.

A subset leaves out a relation between a host and its features when none of the features it names is in the file, and selecting a storey stays fast for long chains of hosted elements.
