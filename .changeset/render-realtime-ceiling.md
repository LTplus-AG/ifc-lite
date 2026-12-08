---
"@ifc-lite/viewer": patch
---

Render mode navigates at the display's frame rate, up to 60 frames a second: the path-traced preview no longer falls back to the slow full render between camera edits, picks its resolution from how fast previews reach the screen, and pressing Render again within 30 seconds resumes the stopped session at once instead of starting a new one.
