---
"@ifc-lite/viewer": minor
---

Walk mode can start from a spot you pick ([#12224](https://github.com/LTplus-AG/ifc-lite/issues/12224)). "Walk from point" on the Home ribbon (or the command palette) arms a pick: orbit to the spot, click it, and Walk starts there at eye height, facing the way you looked at it. A click on a wall stands you on the floor in front of it; a miss cancels. Walk still starts from the current view as before.

C now crouches as well as Z. While floating (collision off), Shift goes up like Space; while walking it still runs. The walk HUD shows the keys for the current mode.
