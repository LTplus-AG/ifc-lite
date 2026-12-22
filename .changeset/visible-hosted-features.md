---
"@ifc-lite/export": patch
---

Keep openings and projections when isolating their hosts in IFC exports, and leave them out when their hosts are hidden. Explicitly hidden features stay excluded.

A malformed relationship that holds a list where one host or feature belongs can hide a feature but never adds one to the export.
