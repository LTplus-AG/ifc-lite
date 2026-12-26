---
"@ifc-lite/viewer": patch
---

Preserve IFC placement references when receiving another editor's storey move or elevation edit. The viewer warns when it rejects malformed room attributes and retains the valid source value. STEP owners and joined editors both receive edits that unlink the last child of an aggregate or nest.
