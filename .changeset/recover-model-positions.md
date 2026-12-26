---
"@ifc-lite/viewer": patch
---

If the viewer can’t read saved model positions, it explains why saving is paused. When only some positions are damaged, the others still load and **Discard** deletes only the damaged ones. If the entire record is unreadable, including when a newer viewer saved it, **Discard** deletes all saved model positions for this project location, including those of closed models. Nothing is deleted until you choose **Discard**. Saving then resumes. You can’t undo the deletion.

The viewer coordinates saves and discards across tabs. If the browser can’t provide a shared lock, the viewer pauses local saves and explains how to export positions to a file.
