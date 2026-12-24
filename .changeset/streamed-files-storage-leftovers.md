---
"@ifc-lite/viewer": patch
---

A large streamed IFC file now ends with the right message whichever request first finds that the browser lost its working files, also a search by GlobalId or the properties panel. Before, the model still counted as loaded and offered no Retry. A write that is cut short says that the storage is full or lost, not a raw error. If the browser doesn't answer how much storage there is, or the storage worker never starts, the message with Retry comes after about 30 seconds, not after 10 minutes or never. A browser without workers gets the storage message as well. Test files that a closed tab left in the browser storage are removed after a day.
