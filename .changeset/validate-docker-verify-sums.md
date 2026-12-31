---
"@ifc-lite/validate": minor
"@ifc-lite/cli": minor
---

`--rattle-verify-sums` now checks the programs of a Docker image too. Before, together with `--rattle-docker` it compared at most the rule tables, never the programs, and the report still gave the hashes of the manifest as those of the programs. Results of such runs say nothing about which programs ran. Now the programs and tables are copied out of the image and compared before any program starts. A difference or a missing entry is an error.

`attestation.binariesUsed` holds only hashes computed from the programs' own bytes, also without a manifest; it was `docker:<image>` before. The new `attestation.dockerImageId` names the image that was checked. Every program runs from this id, so a tag that moves in the meantime has no effect, and an `ENTRYPOINT` in the image is ignored.
