---
"@ifc-lite/viewer": patch
---

Render starts with one press. The View ribbon's Render button, its command palette entry and opening the Render panel from the rail now open the panel and start tracing; pressing Render again stops it and hands the right pane back to Properties (when Render sits in the lower half of a split pane, that half closes instead). Render traces while its panel is shown: closing the panel, or switching the pane away from it, stops rendering. Opening the panel before a model has finished loading, or with everything hidden, starts rendering once there is something to trace. The panel's header button reads Render or Stop instead of a "Render mode" toggle.

Navigation stays path-traced. While the camera moves, Render shows MuTracer's denoised preview at an adaptive, reduced resolution instead of dropping back to the raster view; the full-resolution image refines as soon as the camera stops, with batched sampling and denoised intermediate images. Changing light, sun, HDRI or quality keeps the current image on screen while the new one traces; only geometry and viewport-size changes hide it. The ground can show sparse shadow specks in the moving preview; they clear in the final image.
