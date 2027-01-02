---
"@ifc-lite/bcf": patch
---

Opening a BCF file with `readBCF` now warns instead of silently dropping data or losing a topic in four broken-archive cases:

- A damaged standalone default `snapshot.png`/`snapshot.jpg` now emits a warning and keeps the topic instead of dropping the whole topic.
- A UUID topic folder directly under the archive root that holds a `.bcfv` file without `markup.bcf` now emits a warning while the remaining topics still load.
- A comment whose `<Viewpoint Guid>` refers to a viewpoint neither loaded nor declared in `markup.bcf` (matching GUIDs case-insensitively) now emits a warning while keeping the comment and its original GUID.
- An unreadable `.bcfv` file that yields no camera, components, lines, clipping planes, or bitmaps and has neither a closing `VisualizationInfo` tag nor a self-closing root is now rejected with a warning instead of creating an empty viewpoint with a random GUID, while any declared snapshot still loads under the markup's GUID.
