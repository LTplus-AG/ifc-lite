---
"@ifc-lite/renderer": patch
---

Sun shadows appear for every loaded scene. The shadow map was fitted to tracked model bounds, which a host that uploads geometry to the scene directly leaves unset or behind, so shadows were missing or covered only one of several models. It is now fitted to what the scene draws.
