---
"@ifc-lite/viewer": patch
---

Lists that were cut off now scroll to their last row.

- Before an extension is installed, the list of its permissions stopped after about four rows and did not scroll. Permissions further down, high-risk ones included, could be approved without being seen. In an example with 14 permissions, four were fully visible.
- In the IDS correction, elements further down the list could not be seen or unticked, but still got the new value. The dialog now also works in a short window.
- Long tables in extension panels were cut off in the same way.
