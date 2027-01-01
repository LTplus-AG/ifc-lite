---
"@ifc-lite/renderer": patch
---

Refresh renderer bounds on first access after a full scene clear when no extent-defining overlay remains, so the next camera fit uses the current meshes and point clouds.
