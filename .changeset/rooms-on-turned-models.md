---
"@ifc-lite/viewer": patch
---

The Room tool now finds the rooms of a model that was turned, and counts walls that are drawn as repeated shapes. Before, a turned model gave no rooms because its turn was applied twice, and repeated walls were left out once the model's other shapes were in memory (#14787).
