---
"@ifc-lite/server-bin": patch
---

Release the context cache writer lock explicitly on drop so concurrent child process spawns do not leave the lock held with a stale "cache writer busy" error, and log the failure reason when footprint cache publication fails.
