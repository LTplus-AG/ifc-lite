---
"@ifc-lite/data": minor
"@ifc-lite/parser": patch
"@ifc-lite/viewer": patch
---

Shorten the pause when a large model's parsed data reaches the viewer. The parser worker now transfers relationship, storey, container and property lookups as typed columns instead of maps that the browser rebuilds entry by entry, and builds each map when something first reads it. The viewer no longer prints and hashes a line of text per element to key its annotation cache, and the status bar and model panel share one scan of the elements that have geometry. `relationshipGraphToColumns` takes an optional second argument that packs the row lookup.
