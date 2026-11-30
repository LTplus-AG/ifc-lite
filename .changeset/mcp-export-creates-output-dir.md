---
"@ifc-lite/mcp": patch
---

Export tools (`export_ifc`, `export_csv`, `export_json`, `export_glb`, `export_obj`, `export_ifcx`, `export_usd`, `export_3dm`) create missing parent directories of `file_path` instead of failing with a raw `ENOENT`. The path is still checked against the allowed roots first.
