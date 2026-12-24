---
"@ifc-lite/renderer": minor
---

`Camera.getMoveCount()` tells whether somebody has moved the camera. It rises with every change of the view a caller makes and with every tween it starts, but not while a tween or inertia that is already running moves the camera on. An app that computes a view in the background needs this to drop a late result: the camera is moved from many places, and comparing poses cannot tell a new move from the end of an earlier animation.

`animateTo` and `animateToWithUp` apply the pose at once when the duration is not a finite number. Before, the camera did not get there and the returned promise never resolved.
