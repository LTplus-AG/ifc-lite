---
"@ifc-lite/mcp": minor
---

The `modelIds` of a token now also apply to the files of loaded models. This concerns programs that embed the server and set `modelIds`; the command line server never sets it.

- Without `--allow` (`allowedPaths`), the folder of a loaded model is an allowed folder only for a token that may read the model. The working and temp folders stay allowed. To let a limited token use another folder, set `--allow <folder>` (`allowedPaths`). `--allow` replaces the default folders for every token, so name every folder that is still needed, including those of the models and the working and temp folders.
- The file of a loaded model that the token may not read cannot be opened by any tool, also with `--allow`.

Tokens without `modelIds` are not affected.
