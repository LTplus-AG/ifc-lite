---
"@ifc-lite/renderer": patch
---

Extract attachment texture management (`pipeline-attachments.ts`) and group(1) environment/shadow resources (`pipeline-environment.ts`) out of `pipeline.ts`, replacing the `device.limits` double-cast with a typed check.
