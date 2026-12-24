---
"@ifc-lite/viewer": patch
---

Importing a schedule in the Gantt panel no longer puts it into another model that became active while the file was still being read. Nothing is imported then, and a message says so. The import now also asks before it replaces an edited schedule whose tasks were all deleted.
