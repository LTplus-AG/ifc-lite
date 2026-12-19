---
"@ifc-lite/wasm": patch
---

LandXML import refuses or keeps data it used to lose or misread. In the streamed import (`createLandXmlTinStreamSession`), `drain` returns the events it already took off the queue when the next one is larger than the budget, instead of dropping them with the error, and `finishCursor` called while output is still pending is a recoverable "drain first" error that leaves the input open, instead of ending the input early. A `PntList2D`/`PntList3D` past the vertex limit is refused as `LimitExceeded` in a parcel too, instead of keeping the parcel as preserved-only. A `<Location>` inside a `<Parcel>` no longer aborts the whole file, and an empty `<CgPoints/>` outside the point scopes no longer clears the scope later `pntRef`s resolve in.
