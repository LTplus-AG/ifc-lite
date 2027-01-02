---
"@ifc-lite/bcf": patch
---

Keep files in a BCF that the package doesn't read, such as attached documents, when it is opened with `readBCF`, edited and saved with `writeBCF`. This also works for shallow copies (`{ ...topic }`). A file is left out with a warning if it would exceed the limits for the number or unpacked size of files, can't be unpacked, has an unsafe or too long path, or could be mistaken for the image of a view that has none.
