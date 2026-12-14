---
"@ifc-lite/lca": minor
---

Add `@ifc-lite/lca/model-matcher`: retrieve-and-rerank matching on `@ifc-lite/ai`. The lexical matcher shortlists KBOB entries, widening to the element type's groups when it finds nothing good, and a language model ranks the shortlist. Model failures throw `ModelMatchError` instead of falling back to the lexical order. `scripts/bench-matcher.mjs --model` measures it on the matching benchmark. Reranking lifted holdout top-1 from 11/20 to 15/20, measured before later lexical fixes brought the lexical matcher to 14/20.
