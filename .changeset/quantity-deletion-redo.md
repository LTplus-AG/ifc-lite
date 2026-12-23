---
"@ifc-lite/mutations": patch
---

Redoing a replayed deletion of a quantity set or of one quantity keeps the deletion, also when the view gets its quantity reader only afterwards. Before, the deletion was lost on redo, and the set came back once the reader was installed. Undoing or redoing such a deletion also keeps the quantities that the view itself had added to the set.
