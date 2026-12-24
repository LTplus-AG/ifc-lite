---
"@ifc-lite/viewer": patch
---

After Frame in a large streamed file, the framed element itself is loaded first (#14930). In dense buildings many tiles count the same, so the one with the element could come after twenty others and the element stayed a rough box meanwhile. With several elements, up to 24 of their tiles come before the others. They stay first while the view is on them, also when the GPU memory is full.
