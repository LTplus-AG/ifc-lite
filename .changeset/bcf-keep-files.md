---
"@ifc-lite/bcf": patch
---

Keep unread topic and project files from `.bcfzip` archives across `readBCF` and `writeBCF` (including shallow spread copies as used by the viewer store), unpacking them lazily on save and skipping any kept file that would exceed entry/expanded-byte limits or fail to unpack.
