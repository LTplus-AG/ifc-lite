---
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/viewer": patch
---

Comparing two versions of a file with several projects now reads each element in the units of its own project. Before, elements of a later project were read in the first project's units, so a width that was only written in another unit was reported as changed, and a real change could be missed. This applies to Compare in the viewer, to `ifc-lite diff --by-content` and `git-diff`, and to the MCP tool `model_diff`. Level markers and storey filters show heights of a later project in its own units too.
