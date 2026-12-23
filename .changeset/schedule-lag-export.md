---
"@ifc-lite/parser": minor
"@ifc-lite/viewer": patch
---

The IFC export of an edited schedule keeps the lags of its dependencies as they were in the source file. Before, a lag given as a ratio of the predecessor's duration was dropped, and a lag in elapsed time was written as working time. In IFC2X3 files, which give a lag as a number in the time unit of the project, lags are now read, and written in that form. When a lag cannot be kept, a message after the export gives the number of such dependencies.

In `@ifc-lite/parser`, `ScheduleSequenceInfo` has the new fields `timeLagRatio`, `timeLagDurationType` and `timeLagUnsupported`. `serializeScheduleToStep` takes `ifc2x3TimeUnitSeconds` for an IFC2X3 file, which `projectTimeUnitSeconds` gives, and counts `lagsNotKept`.
