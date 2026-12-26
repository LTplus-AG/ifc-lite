---
"@ifc-lite/viewer": patch
---

Large streamed models no longer load and evict the same tiles repeatedly during slow camera movement (#14929). Off-screen tiles no longer displace wanted resident tiles or refetch while the pool is full, concurrent uploads wait for higher-ranked deferred GPU memory releases instead of stealing freed pages, and the loaded-tile bonus stays local to the view where each tile loaded so large camera jumps do not keep stale distant tiles ahead of closer foreground ones.
