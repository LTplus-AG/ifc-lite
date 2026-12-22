---
"@ifc-lite/viewer": patch
---

When the first model failed to load after its geometry was already drawn, a second model added next to it could take the same element ids. A click on the first model then selected an element of the second one, or nothing. The first model now keeps the ids of everything it left on screen, so every element leads back to its own model.
