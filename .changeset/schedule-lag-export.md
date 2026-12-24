---
"@ifc-lite/parser": minor
"@ifc-lite/viewer": patch
---

The IFC export of an edited schedule now keeps a dependency lag that is given as a ratio of the predecessor's duration, and it keeps whether a lag runs in working time or in elapsed time. Before, a ratio was dropped and elapsed time was written as working time. The name and the data origin of an `IfcLagTime` are still lost.

When a lag has no value the reader can use, for example the plain number of an IFC2X3 file, the dependency is written without it, and a short message in the viewer gives the number of such dependencies. The message appears when the schedule is written, before the export has finished. A value that is not a valid duration, such as `two days`, is still written as a duration with the same text and is not counted.

In `@ifc-lite/parser`, `ScheduleSequenceInfo` has the new fields `timeLagRatio`, `timeLagDurationType` and `timeLagUnsupported`, and the statistics of `serializeScheduleToStep` have `lagsNotWritten`.
