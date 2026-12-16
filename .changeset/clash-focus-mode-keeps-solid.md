---
"@ifc-lite/viewer": patch
---

Selecting a clash in Isolate or Highlight mode no longer ends up looking like Ghost, and the magenta overlap volume now shows in every mode. When the true overlap volume was solid, focusing the clash ghosted the whole model whatever "On select" mode was chosen, and the selected pair was still drawn opaque over the volume. Now Isolate keeps only the clashing pair visible, Highlight leaves the model as it was (an existing tree isolation and hidden elements included), and Ghost behaves as before; in every mode the pair is drawn see-through instead of selected while the volume shows, so the volume inside it stays visible. The selection itself, and the Properties panel, are unchanged.
