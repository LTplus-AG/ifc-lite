---
"@ifc-lite/renderer": minor
"@ifc-lite/viewer": patch
---

`OverlayTheme` takes optional `selectionOutline` and `hoverOutline` colours (sRGB-direct), so the selection and hover outlines follow the overlay theme like the selection fill does; omitted, they keep the historic selection blue. The viewer names its 3D highlight groups as theme tokens, `highlight-primary` (selection fill, outline and section cap), `highlight-secondary` (hover pre-highlight outline) and `highlight-muted` (the hovered section cap), and drives the renderer and the section caps from them.
