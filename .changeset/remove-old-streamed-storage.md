---
"@ifc-lite/viewer": patch
---

The viewer now limits the prepared data it stores for streamed IFC files. When a newly opened large file has been prepared and the prepared data of all files together takes more than 10 GiB, the data of the files opened longest ago is removed. This is a target, not a fixed ceiling: the data of files that are open in a tab stays, also above it. When there is too little space for a new file, old prepared data is removed first, but only if that is expected to make enough room. Your IFC files are never touched. A file whose prepared data was removed is prepared again when you open it.
