---
'@ifc-lite/viewer': patch
---

Publishing a layer no longer deletes a colleague's value of a property or quantity that you had only added and deleted again yourself. A property that is in the file, that came from somebody else, or that you had already published, is still deleted. That now also holds for a set that you delete as a whole: the values that somebody else in a shared room had written into it, and those in an earlier layer that was stored but did not load, no longer stay with the others. When a layer is stored but does not load, the message now also says that Undo does not remove your edits from the stored layer.
