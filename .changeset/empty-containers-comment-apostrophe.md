---
"@ifc-lite/export": patch
---

Skip `/* ... */` STEP comments (including apostrophes and `=` inside comments) in the merged empty-container reference scanners so `dropEmptyContainers` keeps containers referenced past commented trivia, matching the Rust writer.
