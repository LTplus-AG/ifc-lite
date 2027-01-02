# @ifc-lite/host-protocol

## 2.1.2

### Patch Changes

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.

## 2.1.1

### Patch Changes

- [#13557](https://github.com/LTplus-AG/ifc-lite/pull/13557) [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#13649](https://github.com/LTplus-AG/ifc-lite/pull/13649) [`71d7953`](https://github.com/LTplus-AG/ifc-lite/commit/71d7953d17f21b9178d7ac4e2cb0a871ae27a382) Thanks [@louistrue](https://github.com/louistrue)! - Replace avoidable `as unknown as` casts and an unannotated promise swallow with typed guards and explicit decoders. Public signatures are unchanged. Stored BCF publication records now decode to fresh records, and fields that must be strings (`state`, failure `code`, receipt `evidence`, check `result`) are no longer accepted as single-element arrays. `parseTagRules` and `parseCheckJobs` in `@ifc-lite/flow-nodes` now return fresh objects with only their declared fields: undeclared keys on rules, jobs and sources are dropped, including `filename` on an embedded source and `name` on a slot source, which `ResourceSource` does not declare for those kinds. Validation is unchanged, so the same inputs are accepted and refused as before.

## 2.1.0

### Minor Changes

- [#12172](https://github.com/LTplus-AG/ifc-lite/pull/12172) [`275e5e6`](https://github.com/LTplus-AG/ifc-lite/commit/275e5e6928ac3b156d0987f609e029ce4741fabc) Thanks [@louistrue](https://github.com/louistrue)! - Host protocol 2.1: a host page that reloads no longer loses the viewer's events from the gap before its new hello (in browsers that never report a port closing, the viewer posted them to the old page's dead port). New capability `connection.resume`: a hello with `resume` gets the viewer's `stream` and numbered events (`seq`); the viewer keeps the last 64 events it posted, and a hello that names the point its previous page reached (`resume: { stream, seq }`) gets the newer ones again, each once, filtered by its `wants`. `connectViewer` always asks for numbering, takes `resumeFrom`, drops an event it already read, and exposes `ViewerConnection.resumePoint` for the page to keep across a reload. A host that does not ask sees no new members, so 2.0 hosts are unchanged. The package exports `createEventLog`, `readResume`, `MAX_RESUME_EVENTS` and the `ResumePoint` type ([#12106](https://github.com/LTplus-AG/ifc-lite/issues/12106)).

## 2.0.0

### Major Changes

- [#12084](https://github.com/LTplus-AG/ifc-lite/pull/12084) [`92ab6fb`](https://github.com/LTplus-AG/ifc-lite/commit/92ab6fba0d3431a0b54074176b86218e669828b6) Thanks [@louistrue](https://github.com/louistrue)! - New package `@ifc-lite/host-protocol`: the versioned contract between the viewer and the app that embeds it or a panel it loads. It is dependency-free and holds the message types and JSON Schemas of the window-message bridge (protocol version 1, unchanged), protocol version 2 (a `hello` with the protocol version and a capability list, then every message over a `MessagePort`), the compatibility rules (same major required; features by capability, never by comparing minors; the viewer keeps the previous major for at least three months or twelve weekly releases), `connectViewer()` for host and panel code, `fakeViewer()` for contract tests, and recorded transcripts both sides replay. The package's major follows the protocol's, so its first release is 2.0.0. In the viewer, the bridge reads its types and request checks from the package and accepts a version 2 hello from the embedding window at exactly `host.origin`: it answers on the transferred port, refuses another major or a malformed hello there, lets a new hello replace the open connection (so a reloaded host page can connect again), and then sends the events the host wants on the port instead of the window. Version 1 window messages behave exactly as before and are deprecated; the first version 1 request logs a console warning.

### Minor Changes

- [#12170](https://github.com/LTplus-AG/ifc-lite/pull/12170) [`87da05e`](https://github.com/LTplus-AG/ifc-lite/commit/87da05ed8ce48a3747b6eedba885e13cabf97b0c) Thanks [@louistrue](https://github.com/louistrue)! - Hosts: the viewer and the published JSON Schemas now accept the same strings. A saved view's model ids and GlobalIds, and a clash decision's `legacyKey` and `comment`, are counted in code points as the schemas' `maxLength` counts them, so an id or comment with characters outside the Basic Multilingual Plane is no longer refused by the viewer after passing the schema. The package exports `codePointLength()` and `withinCodePoints()` for hosts that check lengths themselves. "Save view" reports `{ ok: false, error }` instead of handing over a view with more than 200,000 named hidden or isolated elements, which the viewer would refuse to apply again. With a host attached, its toast now says the view was handed over for saving rather than saved, since the host stores it and may still ask for a name or refuse ([#12110](https://github.com/LTplus-AG/ifc-lite/issues/12110), [#12169](https://github.com/LTplus-AG/ifc-lite/issues/12169)).
