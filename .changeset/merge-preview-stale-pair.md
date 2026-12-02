---
"@ifc-lite/viewer": patch
---

The layer merge panel no longer shows a merge preview against a different candidate or target than the one it was computed for. A preview still in flight when the candidate or target selection changed used to land afterwards: its conflicts, required checks and error were shown for the new pair, and Execute could run its resolutions there. Such an answer is now dropped, and it can no longer clear the busy state of a newer preview. A merge already requested still reports its result and refreshes the lists when the selection changed meanwhile, but its outcome is no longer shown against the new pair.
