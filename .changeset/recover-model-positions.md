---
"@ifc-lite/viewer": patch
---

If the viewer can’t read saved model positions, it explains why saving is paused. When only some positions are damaged, the others still load and **Discard** deletes only the damaged ones. If the entire record is unreadable, including when a newer viewer saved it, **Discard** deletes all saved model positions for this project location, including those of closed models. Nothing is deleted until you choose **Discard**. Saving then resumes. You can’t undo the deletion.

A move waiting to save keeps its original model and project location even if you close the model. At 1,000 saved positions, you can still update an existing position. Adding another reports a failed save and leaves every saved position intact.

The viewer coordinates saves and discards across tabs when the browser supports Web Locks. Otherwise it checks for changes immediately before writing. Two tabs saving at exactly the same time can still overwrite each other in that case.
