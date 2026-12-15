---
'@ifc-lite/lists': patch
'@ifc-lite/viewer': patch
---

A list definition that repeats a column id now loads with unique ids: each repeat after the first gets `<id>-<n>`, and the first keeps its id, so the list's grouping and sort still name the same column. In the viewer, grouping, sums, the schedule sort, the export and the results table's sort and colour-by now act on the column you pick, not on the first column with that id.
