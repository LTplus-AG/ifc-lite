---
'@ifc-lite/viewer': patch
---

Turning an element now shows it exactly where the saved file will have it: about its placement point, with its doors, windows and parts, also when it is drawn as a repeated part, in a turned or aligned model and on a turned storey. Undo and redo turn it back and again, for everyone in a shared room as well, and changing the reference model keeps the turn. An element that is moved while its shape is being rebuilt no longer shows the move twice or not at all, and an element that is moved or turned while the first file is still loading ends up whole in its new place. A copy appears at the right place from the first moment in turned models (#14913).
