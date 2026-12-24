---
"@ifc-lite/export": patch
---

A merged export now names everything that is missing from it because a model was edited.

- A relationship or style that is missing because an edit deleted what it refers to now has a line in `stats.warnings`, with the name of the model in front. So does a type assignment that ended because an element got another class. A single export already listed them; a merge left them out without a message.
- An edited model with two records under one id is named too: only the last one is written.
- The lines about records left out now always write the class in the IFC spelling, such as `IfcRelAggregates`, also for relationships and styles created in the session.
