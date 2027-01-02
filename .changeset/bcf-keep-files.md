---
"@ifc-lite/bcf": patch
---

Keep files in a BCF that the package doesn't read, such as attached documents, when it is opened with `readBCF`, edited and saved with `writeBCF`. This also works for shallow copies (`{ ...topic }`). A file is left out with a warning if it would break the size limits, can't be unpacked, has a path that is too long, or would be mistaken for the image of a view.
