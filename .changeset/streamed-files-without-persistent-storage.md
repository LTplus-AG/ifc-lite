---
"@ifc-lite/viewer": patch
---

IFC files of 2 GiB and more open again when the browser does not promise to keep the site's storage. Chrome refuses that promise to almost every first-time visitor, so these files were refused with advice about private windows that did not apply. If the browser can no longer read the working files while such a model is opened, loading or shown, the viewer now says so and offers to load it again, instead of waiting forever or leaving parts of the model out. The other storage refusals are translated and name their real reason.
