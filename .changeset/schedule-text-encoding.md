---
"@ifc-lite/parser": patch
"@ifc-lite/viewer": patch
---

The schedule export writes special characters in names and descriptions the way the rest of the IFC export does. A task called "Lüftung", or one with a line break in its name, went into the file as direct UTF-8, which programs such as Solibri can refuse or show wrongly. Umlauts, line breaks and other special characters of tasks, schedules and calendars are now written as `\X2\…\X0\`.
