---
"@ifc-lite/parser": minor
"@ifc-lite/mutations": minor
"@ifc-lite/rules": patch
"@ifc-lite/sdk": patch
---

Filters and rules by a property stay fast on a STEP model after an element was selected or edited. `MutablePropertyView.getForEntity` takes a test of set names as the option `asked` and returns only the sets it accepts, with all edits applied. An on-demand property reader registered with `setOnDemandExtractor(extractor, { readsByName: true })` gets the test and need not read the others; the type for it is `NamedPropertyExtractor`. Any other reader is called as before. `extractPropertiesOnDemand` in `@ifc-lite/parser` takes the same option after the occurrence and does not decode the members of sets it refuses. `ownPropertySetsFor` in `@ifc-lite/rules` takes it as well and hands it to the view, if there is one. Without the test both work as before. Sets inherited from a type are still decoded in full.
