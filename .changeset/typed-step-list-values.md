---
"@ifc-lite/export": patch
---

The TypeScript STEP exporter now keeps numbers and booleans typed in property lists. Mixed lists use strings, with one warning per property name. Long strings use IfcText throughout the list.
