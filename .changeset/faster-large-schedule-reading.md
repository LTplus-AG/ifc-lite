---
"@ifc-lite/parser": patch
---

Reading large 4D construction schedules from IFC files is faster: deduplicating task, work-schedule, output-product, and work-calendar links now scales linearly with the number of tasks instead of scanning each growing list on every link, while keeping the exact same order and output.
