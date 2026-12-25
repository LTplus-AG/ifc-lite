---
"@ifc-lite/bcf": patch
---

Opening a large `.bcfzip` archive with hundreds or thousands of topics now runs in linear time instead of scanning the full archive listing for every topic, streams standard deflate entries without per-chunk timer overhead, and encodes snapshot previews without byte-by-byte string concatenation. Topic order, viewpoint order, warnings, duplicate-GUID tie-breaking, and archive size and expansion limits stay unchanged.
