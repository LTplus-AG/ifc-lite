---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

See-through parts are drawn in a fixed order, so opening the same file again gives a more repeatable picture, for example with "Fade the rest (X-Ray)". Before, their order followed the order in which the shapes were loaded.
