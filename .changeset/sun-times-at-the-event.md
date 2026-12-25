---
"@ifc-lite/solar": patch
"@ifc-lite/viewer": patch
---

Fix sunrise and sunset times far from Greenwich and at high latitudes. `sunTimes` used the sun's position at 12:00 UTC for every event. It now uses the position at the event itself. Times move by up to about two and a half minutes at 61° latitude, and by up to half an hour next to the days without a sunset. On the first and last day of the midnight sun, a sunrise without a sunset (or the reverse) is now reported.
