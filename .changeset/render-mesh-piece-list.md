---
"@ifc-lite/renderer": minor
---

`SceneContents` exposes `getMeshDataPieceList(expressId)`: the pieces stored under an entity, with a colour-merged batch listed whole rather than extracted. Render mode reads piece types through it, so hiding an element no longer copies geometry out of a merged batch just to read its type.
