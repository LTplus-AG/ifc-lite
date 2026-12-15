---
"@ifc-lite/parser": minor
---

Bound IFCZIP archive metadata before JSZip materialization and inflate each entry into one validated output allocation. The default model limit stays at 4 GiB, but the ZIP reader cannot extract a single entry of 2 GiB or more.

`unwrapIfcZip`, `unwrapIfcZipView`, `unwrapIfcZipWithResources`, and `parseAuto`/`parseModel` on IFCZIP input now refuse archives they used to open:

- more than 4096 central-directory entries;
- a central directory over 16 MiB, central-directory extra fields over 1 MiB in total (counting the bytes JSZip reads when a field runs past its extra-field region), or local file names over 16 MiB in total;
- ZIP64 sizes or offsets of 4 GiB or more, which JSZip truncated and read from the wrong place.

On ZIP input, `unwrapIfcZipWithResources` also throws a `RangeError` for a NaN or negative `maxModelBytes`; NaN used to mean no limit. Non-ZIP input still returns unchanged.

Archives that already failed in JSZip now fail earlier with a clear message: multi-volume ZIP64 archives, ZIP64 extensible data, directory, local-header or ZIP64-record offsets of 2 GiB or more, directory entries with a ZIP64 sentinel but no usable ZIP64 field, entries of 2 GiB or more, and entries whose data does not match their declared size.

An image whose data does not match its declared size, whose size metadata JSZip misread, or whose buffer cannot be allocated used to fail the whole load. It is now skipped and sets `resourcesIncomplete`, and the bytes it allocated count against the 512 MiB image budget. A DEFLATE stream error that the decompressor detects in an image still fails the archive.
