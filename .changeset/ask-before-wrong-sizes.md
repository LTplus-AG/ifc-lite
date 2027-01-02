---
"@ifc-lite/viewer": patch
---

The viewer asks before it exports an IFC file whose sizes, positions or values are or may be wrong: after a deleted `IfcProject` left its elements or its map conversion in another length unit, when a unit, a map unit or the factors of a map conversion could not be written or read, when merged models keep different units or have areas or volumes that are read in the unit of the first model, and when georeferencing property sets or a map scale no longer fit. The question lists the warnings of this export. Cancel writes no file; "Export anyway" writes the same file as before, and its warnings are not shown a second time. An export without such a warning runs without a question, and scripts, the SDK, the CLI and the MCP server only warn, as before.
