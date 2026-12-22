---
"@ifc-lite/parser": patch
---

Read type properties faster after an edit in models where one type relationship cannot be read. The element's own relationships are read first; the whole model is indexed only when many elements are read. Renaming a type relationship no longer changes which type an element gets. If an element in such a model has two type relationships, it now gets the same type after the model is reopened from the cache.
