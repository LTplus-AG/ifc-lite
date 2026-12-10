---
"@ifc-lite/viewer": patch
---

The `perf-global-instancing` PostHog flag turns on the global instance plan (`perf.globalInstancing`) again. Since the deadline bridge (#13103) the flag was a kill-switch, so the viewer ignored that key; it is a ramp again now that the plan's job cap (#13138) removes its first-frame cost on very large models. It stays off by default, and the global and `?perf.globalInstancing` URL parameter still take precedence.
