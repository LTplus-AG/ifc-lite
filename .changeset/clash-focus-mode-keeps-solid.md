---
"@ifc-lite/viewer": patch
---

Selecting a clash in Isolate or Highlight mode no longer ends up looking like Ghost, and the magenta overlap volume now shows in every mode. When the true overlap volume was solid, focusing the clash ghosted the whole model whatever "On select" mode was chosen, dropped the two clash colours, and the selected pair was still drawn opaque over the volume. Now Isolate keeps only the clashing pair visible, Highlight shows the rest of the model as well (it clears any isolation or X-ray, so the clashing pair is always visible), and Ghost behaves as before. In every mode the pair keeps its two clash colours, drawn see-through, so it is clear which two elements clash and the volume inside them stays visible. Active lens colours no longer disappear while the volume is being computed in Highlight and Isolate. The selection itself, and the Properties panel, are unchanged.
