---
"@ifc-lite/renderer": patch
---

Moving one model no longer discards the screen-corner candidates, grid and
markers built for the other models. A Reposition target pick previews the move
on every pointer move, and each preview used to clear them all, so the corner
snap and its markers only appeared when the cursor happened to stay on the same
snapped point. The moved model's own corners are rebuilt at its new place.
