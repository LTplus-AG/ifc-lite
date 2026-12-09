---
"@ifc-lite/viewer": patch
---

Generate Schedule no longer crashes with "RangeError: Invalid time value" when the start date has a 5-digit year or the days per group and lag push the finish past year 9999. Any start or finish outside years 0000-9999 now gives an empty preview. When there are tasks to schedule, the dialog says the dates can't be scheduled and keeps Generate disabled (with every group skipped as empty it shows the usual no-groups message instead), and the `schedule.generatePreview` and `schedule.generate` agent operations refuse the input instead of returning or committing `NaN` or `+010000` task dates (if the start date parses successfully and all groups are skipped as empty, they return an empty preview or report nothing to generate). The start field also keeps showing a 5-digit year instead of going blank, and the assistant's schedule evidence leaves out a date range outside years 0000-9999 instead of throwing.
