---
"@ifc-lite/renderer": minor
---

`Camera.setAnimationClock(now)` times timed tweens (`animateTo*`) by a caller's clock instead of the wall clock, so a camera path can be sampled offline by setting the time and calling `update()`. The clock must stay above 0.
