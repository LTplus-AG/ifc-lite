---
"@ifc-lite/viewer": patch
---

A glTF Gaussian capture compressed with `KHR_gaussian_splatting_compression_spz_2`, the name CesiumJS, luma.gl and LichtFeld Studio write, is now refused as SPZ compression before decoding. The check knew only `KHR_gaussian_splatting_compression_spz`, so such a file was refused as an unsupported required extension or, when not listed as required, admitted and then failed with "Degenerate Gaussian rotation".
