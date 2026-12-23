---
"@ifc-lite/viewer": patch
---

After a building has moved, Cut building pad now closes its old hole and opens the new one, in every terrain style. Pads of other open buildings follow their buildings too; the pad of a removed building closes at the next cut. A style change no longer leaves a hole in the terrain where a detailed regional terrain was on top.

If the terrain itself was changed in a way that cannot be carried over, for example converted to another coordinate system with noticeable distortion, or if the finished terrain would get too detailed, holes from before stay open. Load the terrain again to close them.
