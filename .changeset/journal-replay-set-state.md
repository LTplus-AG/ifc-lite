---
"@ifc-lite/create": patch
"@ifc-lite/mutations": patch
---

Replaying an exported journal with `importMutations` gives the property and quantity sets of the session again. An edited set copied beside a predefined set of the same name no longer makes the whole import fail, nor does a recorded detach that names a predefined set or no set at all beside one. A copied element no longer gets a deleted property back, and an element that was deleted and restored is no longer deleted by the replay. Journals from earlier versions still import. Replaying, undoing or redoing a quantity set no longer takes over the edits of a set whose name starts with the same text and a colon, such as `Q:Extra` beside `Q`. A copy keeps a predefined set that a replayed detach names, since such a detach never applies. An edit that was imported and exported again still replays only what the first session changed: `setOverlay.recorded` keeps its first recorded state.
