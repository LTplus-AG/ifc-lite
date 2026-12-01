---
"@ifc-lite/viewer": patch
---

Opening a checklist file in Manual validation no longer lets a slow earlier pick replace a checklist chosen after it. A file still being read when another file, a recent entry, a library entry, "New checklist" or "Close" is chosen is dropped, so it can no longer swap the open checklist, add itself to Recent or leave its error behind.
