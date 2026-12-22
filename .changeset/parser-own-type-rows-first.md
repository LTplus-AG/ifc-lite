---
"@ifc-lite/parser": patch
---

Read type properties faster after an edit in models where one type relationship cannot be read. The element's own relationships are read first; the whole model is indexed once that is about as cheap, for example when many elements are read or a caller holds the attribute arrays of many added records. Renaming a type relationship no longer changes which type an element gets. If an element in such a model has two type relationships, it now gets the same type after the model is reopened from the cache.

A type or property relationship no longer applies to an element that it names only as quoted text (`{ literal: '#12' }`) or as a typed value (`{ typed: { type: 'IfcInteger', value: 12 } }`). In some states such a relationship gave the element a type, although the saved file never held a reference there. Types, property sets and type quantities now treat such members the same way, as the saved file does. This includes quoted text in an opened file.
