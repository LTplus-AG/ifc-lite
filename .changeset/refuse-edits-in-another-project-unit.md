---
"@ifc-lite/create": minor
"@ifc-lite/mcp": patch
"@ifc-lite/sdk": patch
"@ifc-lite/viewer": patch
---

In a file with several projects, moving, turning, resizing, copying, splitting or cutting an element is refused when its project has another length unit than the first project, or one that cannot be read. The same goes for new elements and storeys in such a project, for attaching the top of an element, and for giving an element or a type a material layer set. A plain material can still be assigned. The lengths would otherwise be written in the wrong unit, for example 1 mm instead of 1 m. Files with one project, and projects with the same length unit, are edited as before. `assertElementUnit` is the check itself, for code that writes lengths of its own.

`geometry_bbox` converts the sizes of such elements into the length unit of the file, names that unit in the new field `unit`, and lists the elements whose sizes it cannot convert.
