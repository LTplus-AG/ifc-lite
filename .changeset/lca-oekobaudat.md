---
'@ifc-lite/lca': minor
---

Extend the `lcadata/dataset@1` contract with source capabilities (`system`, available `indicators`, EN 15804 `modules`, `biogenicCarbonUnit`, and release provenance) without breaking existing KBOB documents or callers. Add the ÖKOBAUDAT client-side CSV and ILCD+EPD adapters (`oekobaudatSource`, `oekobaudatFileSource`, `parseOekobaudatCsv`, `parseOekobaudatIlcd`) with pinned SHA-256 verification, strict EN 15804 GWP and module rules (A1-A3 + C3 + C4, module D and biogenic carbon kept separate, EF 3.1 > EF 3.0 > EN 15804+A1 priority), `compareAssessments`, and source-scoped ÖKOBAUDAT lexical matching.
