---
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

Name the edits a merge did not write.

- A merge now says which edits of a model it refused, such as `LongDescription` on an `IfcTask` in an IFC2X3 file. Before, such an edit was missing from the merged file without a message. `stats.refusedEditWarnings` of a single export holds these messages on their own.
- The types for viewer scripts no longer offer `onWarnings` in `bim.export.ifc`. A script could not receive the call. The viewer still shows a notice and prints the messages to the console.
