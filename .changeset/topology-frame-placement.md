---
"@ifc-lite/renderer": patch
---

Moving geometry no longer leaves a bucket that cannot be rebuilt. An element move or rotation now routes the moved mesh again when its bucket's f32 frame no longer holds it, and a model placement moves its buckets' routing frames with it. Before, the next rebuild could find no frame holding every member and threw "Unable to resolve a topology-safe GPU frame for mesh geometry".
