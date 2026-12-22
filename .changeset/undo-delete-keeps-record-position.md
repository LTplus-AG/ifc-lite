---
"@ifc-lite/mutations": patch
"@ifc-lite/viewer": patch
---

Undoing the delete of an added record puts it back at its old position among the added records. It used to return after all other added records, which changed the line order of the exported file. This also holds when one step deletes several records. A record that is new to the view is still added at the end. Undoing deletes in a session with many added records is much faster.
