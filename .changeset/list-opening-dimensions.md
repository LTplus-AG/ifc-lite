---
"@ifc-lite/lists": patch
---

The Door Schedule and Window Schedule presets now fill Width and Height from the opening's OverallWidth and OverallHeight when the model has no Qto_DoorBaseQuantities or Qto_WindowBaseQuantities, so models from most authoring tools no longer show blank size columns. An authored quantity still wins.
