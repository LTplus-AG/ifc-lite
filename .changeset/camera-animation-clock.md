---
"@ifc-lite/renderer": minor
---

`Camera.setAnimationClock(now)` times timed tweens (`animateTo*`) by a caller's clock instead of the wall clock, so a camera path can be sampled offline by setting the time and calling `update()`. Any finite clock value works, 0 and negative included. Replacing it during a tween keeps the tween's elapsed time, and a tween never extrapolates before its start.
