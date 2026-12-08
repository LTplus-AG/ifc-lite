---
"@ifc-lite/export": patch
---

Compare repeated GlobalId record content across differing source schemas (after schema conversion) and differing length units (after unit scaling into the merge's primary unit) in both TypeScript and Rust merged STEP export, keeping edited copies apart while continuing to unify spatial containers by GlobalId. Work-control durations, IFC2X3 calendar dates and enumerated values with an explicit unit compare as they are written. Profile values use declared profile units, and repeated work plans compare durations in seconds when exporting to IFC2X3.
