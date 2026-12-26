---
"@ifc-lite/create": major
"@ifc-lite/sdk": patch
"@ifc-lite/viewer": patch
---

Adding or copying an element is now refused when the file declares a length unit that cannot be read. When you add an element, the message names the length unit. When you copy one, the message says that the element has no placement to copy from. Until now the lengths were written as if the file were in metres. A file that declares no length unit is still in metres.

**Breaking for `@ifc-lite/create`:** functions that need the length unit of an opened model now throw for such a file, for example `resolveSpatialAnchor` and `resolveDuplicateSource`. The result of `resolveAuthoringAnchor` throws when its `lengthUnitScale` is read. If your code opens files from others, catch the error and show its message. To edit such a file, correct its length unit first and open it again.

In `@ifc-lite/sdk`, the `bim.store` methods that add or copy an element now refuse such a file in the same way, with the same messages.
