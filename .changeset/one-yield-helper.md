---
"@ifc-lite/data": minor
"@ifc-lite/parser": patch
"@ifc-lite/geometry": patch
"@ifc-lite/rules": patch
"@ifc-lite/ids": patch
"@ifc-lite/clash": patch
"@ifc-lite/renderer": patch
"@ifc-lite/spatial": patch
"@ifc-lite/drawing-2d": patch
"@ifc-lite/cache": patch
"@ifc-lite/export": patch
"@ifc-lite/mutations": patch
"@ifc-lite/viewer": patch
---

`@ifc-lite/data` now exports the one way to yield to the event loop:
`yieldForPaint()` (a `setTimeout(0)` timer while the tab is visible or there
is no document, `yieldToTask` while hidden), `yieldToEventLoop()`
(`scheduler.yield()` where available, else a MessageChannel task or the
fallback passed in), `yieldToTask()` (a MessageChannel task
that lets queued React renders run first) and `yieldToTimer()` (a plain
`setTimeout(0)`, for steps that must run after a queued timer). The local
copies and inline `setTimeout(0)` yields across these packages now call them.

Yields that used `setTimeout(0)` and now call `yieldForPaint` behave as before
in a visible tab, in Node and in workers, but no longer slow to one yield per
second in a hidden tab. The clash kernel and the viewer's model-open check keep
a plain timer (`yieldToTimer`) because they depend on timer order, so their
hidden-tab pace is unchanged. The native geometry stream and
`buildSpatialIndexAsync` keep their exact previous yields (the stream still
falls back to a timer where `scheduler.yield` is missing, as in WebKit Tauri
shells). The native Tauri bridge no longer leaks a MessagePort per yield.
`@ifc-lite/rules`' `yieldToEventLoop` export is now a re-export of the shared
helper; in Node it uses a MessageChannel instead of `setImmediate`.
