---
"@ifc-lite/viewer": patch
---

An export to IFC2X3 no longer writes schedule records that are invalid in that version. An edited schedule of an IFC2X3 file no longer loses its dates when the file is exported to IFC4 or IFC4X3. In both cases the changes of the schedule are left out, the schedule in the source file stays as it is, everything else is exported, and a message says so. A merged export, which never contains schedule changes, now says so too.
