---
"@ifc-lite/viewer": minor
"@ifc-lite/renderer": minor
"@ifc-lite/site-context": patch
---

Outside Switzerland, the roads of the 2D site plan are also drawn on the loaded terrain in 3D. They follow its surface and stop where it has a gap or ends. Only the outline of the road is drawn, not the borders between neighbouring road areas: dark grey on a plain ground, light with a dark edge on aerial images, in every theme. Buildings hide the roads behind them. Bridges and tunnels stay in the plan only. Where an area holds more than can be drawn, the roads nearest to the site come first, and the Site panel states how far they reach and what was left out.

`Renderer.setLineOverlay` has a new independent channel, `roads`, which never changes the scene bounds. It is drawn 2 CSS pixels wide and 0.01 % of its distance in front of the terrain, 6 cm at 600 m.

`Renderer.setOverlayTheme` takes the optional `roads`: the colour of the `roads` line channel (`line`) and, if wanted, of an edge of 1 CSS pixel (`casing`). Without `roads` the channel takes the overlay line colour and has no edge. The other channels do not change.

`readOsmStreetscape` reads OpenStreetMap's `layer` too: a road above or below another one is reported as elevated or subsurface also where no bridge or tunnel is tagged.
