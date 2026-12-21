---
"@ifc-lite/mutations": minor
---

`MutablePropertyView.subscribeOverlayChanges(listener)` calls the listener after every effective write to a view, including skip-history and remote writes that advance `getMutationRevision()` without any store notification, and returns the unsubscribe. It tells the listener nothing about the write: read what you need afterwards.
