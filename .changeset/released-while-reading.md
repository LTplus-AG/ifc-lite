---
"@ifc-lite/viewer": patch
---

An export with `?perf.gpuOnly` no longer leaves out a model of repeated shapes that is released from memory while another model is read back from the stored copy. Clash detection without web workers now reads released shapes back too, or names the model it can't read.
