---
"@ifc-lite/viewer": patch
---

Cut building pad works any number of times on detailed terrain. Each cut starts from the uncut ground, so after moving the model the old hole closes and the new one is under the model; pads cut for other open models stay. One exception: if the terrain was switched to the Topo style after a cut, the hole from before the switch stays. If a pad cannot be cut, the message says what to do.
