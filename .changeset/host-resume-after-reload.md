---
"@ifc-lite/host-protocol": minor
"@ifc-lite/viewer": minor
---

Host protocol 2.1: a host page that reloads no longer loses the viewer's events from the gap before its new hello (in browsers that never report a port closing, the viewer posted them to the old page's dead port). New capability `connection.resume`: a hello with `resume` gets the viewer's `stream` and numbered events (`seq`); the viewer keeps the last 64 events it posted, and a hello that names the point its previous page reached (`resume: { stream, seq }`) gets the newer ones again, each once, filtered by its `wants`. `connectViewer` always asks for numbering, takes `resumeFrom`, drops an event it already read, and exposes `ViewerConnection.resumePoint` for the page to keep across a reload. A host that does not ask sees no new members, so 2.0 hosts are unchanged. The package exports `createEventLog`, `readResume`, `MAX_RESUME_EVENTS` and the `ResumePoint` type (#12106).
