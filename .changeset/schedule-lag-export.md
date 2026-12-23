---
"@ifc-lite/parser": minor
"@ifc-lite/viewer": patch
---

The IFC export of an edited schedule keeps the lags of its dependencies as they were in the source file. Before, a lag given as a ratio of the predecessor's duration was dropped, and a lag in elapsed time was written as working time. When a lag in the source file cannot be read, a message after the export gives the number of dependencies written without one. In `@ifc-lite/parser`, `ScheduleSequenceInfo` has the new fields `timeLagRatio`, `timeLagDurationType` and `timeLagUnsupported`, and the statistics of `serializeScheduleToStep` have `lagsNotWritten`.
