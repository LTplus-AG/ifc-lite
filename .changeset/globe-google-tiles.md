---
"@ifc-lite/viewer": minor
---

The 3D World can show Google's Photorealistic 3D Tiles as an extra view, with the site's own key. Set `VITE_GOOGLE_MAPS_KEY` to offer them; nothing is asked of Google until a user chooses them on the page, and the open 3D World stays the default. Without a key they are not offered. At the daily limit, or where Google has no 3D data, the open 3D World is shown with a notice. While Google Maps is shown, viewport images cannot be exported and nothing is measured on its surface (#14678).
