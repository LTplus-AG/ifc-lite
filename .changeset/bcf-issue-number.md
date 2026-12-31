---
"@ifc-lite/bcf": patch
"@ifc-lite/bcf-api": patch
"@ifc-lite/viewer": patch
---

Show the issue number of BCF topics in the viewer (prefixed with `#`, from the topic `index`, or a BCF API 3.0 server's own id) in the topic list, the topic details and publication entries, and search topics by number, title or description. A topic created on the server from the panel takes the number the server assigned at once. The BCF reader and the BCF API mapping drop an `index` that is not a 32-bit integer, which previously loaded and then blocked the export.
