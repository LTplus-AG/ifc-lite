# Configuring the Viewer for a Deployment

A host that embeds or deploys the full WebGPU viewer (`apps/viewer`) for its users can choose which features those users see. One organisation wants view and inspect only, another adds checking or AI later. The host hands the stock viewer a configuration at start. No fork and no build per organisation.

| What you need | Package / entry | Guide |
|---|---|---|
| Full configurable WebGPU viewer in your app | `@ifc-lite/host-protocol` (`apps/viewer`) | **This page** |
| Small read-only viewer embedded in your page | `@ifc-lite/embed-sdk` (`apps/viewer-embed`) | [Embedding the Viewer](embedding.md) |
| Build your own WebGPU viewer | `@ifc-lite/renderer` | [Rendering](rendering.md) |
| Lightweight WebGL 2 viewer opened from the CLI | `@ifc-lite/viewer-core` (`ifc-lite view`) | [3D Viewer & Analysis](viewer-api.md) |

!!! warning "Presentation, not protection"
    A feature that is switched off is not rendered or started. Its code still ships in the bundle, and a person with the browser's developer tools can reach it. Whatever must not happen (reading a model, writing one, calling a paid service) has to be refused by the server that owns it.

## The configuration

```json
{
  "version": 1,
  "features": { "default": "all", "disable": ["privacy.analytics", "privacy.notice"] },
  "locale": "de",
  "server": { "url": "/v1/viewing/processor" },
  "open": {
    "processedModel": {
      "sha256": "a91f9cf15d3f70fdd707d8567b5ade051e706af3a807367fa23fc9813f31d96a",
      "bytes": 18587273,
      "name": "Haus A.ifc"
    }
  }
}
```

| Member | Meaning |
| --- | --- |
| `version` | Always `1`. Any other value is refused. |
| `features.default` | `"all"`: every feature is on except those in `disable`. `"none"`: every feature is off except those in `enable`. |
| `features.enable`, `features.disable` | Feature ids. Only the list that matches `default` is read. Ids the viewer does not know are ignored, so a config written for a newer viewer still works on an older one. |
| `gpuTessellation` | Set to `false` to force CPU tessellation for this page load, including when a URL or console override requests experimental WebGPU tessellation. Omit this member to use the viewer's perf flag. |
| `locale` | A BCP 47 tag the host prefers. It is the default: a language the user chose in Settings wins, and the browser's languages come after it. |
| `server.url` | The processing server the viewer asks for server-processed models: a path on the viewer's own origin starting with `/` (recommended; put the server behind your proxy there), or an absolute `https:` URL (`http:` is accepted on an HTTP viewer page or for `localhost`, `127.0.0.1`, and `[::1]`), with no query, fragment or credentials. Anything else, including a path whose `..` segments leave the origin, refuses the configuration. When present it overrides the build's `VITE_IFC_SERVER_URL`; without it the build-time URL still applies. In a build with `VITE_USE_SERVER=true` it also receives uploads of IFC files opened from disk. |
| `open.processedModel` | A model the processing server has already processed, opened as soon as the viewer mounts. `sha256` is the SHA-256 of the source IFC (64 hex characters, either case). `bytes` is its size in bytes, a whole number; `0` when unknown (the model then streams and its size shows as unknown). `name` is the non-empty name to show. It needs a processing server: `server.url`, or the build's `VITE_IFC_SERVER_URL`. The IFC itself never reaches the browser: the viewer asks the processing server for the stored result by hash. With `open` set, a `?processed=` or `?model=` in the page URL is ignored and a collaboration link (`?room=`) does not join its room (each logged once), so none of them replaces the host's model. A host entry can also start a model with the `mountViewer` option `processedModel`. The returned handle has `openProcessedModel(model, options?)` to open one later and `setProcessingServerUrl(url)` to change the default processing server. See [opening processed models](./server.md#opening-a-stored-result-without-the-file). |
| `open.federation` | Several processed models opened together as one federation. `id` names the federation (non-empty, at most 128 characters). `slots` lists 1 to 64 models; the first is the primary model, the others join it. Each slot has `slot` (the host's stable id for it, unique in the federation, at most 128 characters; the loaded model keeps it as its id), `label` (what the model list shows, at most 120 characters), `sha256`, `bytes` and `name` (as in `open.processedModel`), `visible` (whether it starts shown), and an optional `transform`. When `federation` is present the viewer uses it and ignores `processedModel`; see [Opening a federation](#opening-a-federation). |
| `open.view` | A saved view to show once the models named beside it (`processedModel` or `federation`) have loaded: the camera, which models are shown, the hidden or isolated elements, and section planes. Unlike the rest it is lenient: a view this viewer cannot read (another shape, a newer version) is set aside, the models still open, and a host listening through window messages gets `start-view` `{ state: "refused", reason: "invalid-view", error }`. See [Saved views](#saved-views). Older viewers ignore it. |
| `clash` | Clash rules the host defines, such as a coordination round's clash matrix: `{ name, rules }`, at most 500 rules. The clash panel lists them under **Project rules: name**, with those whose `enabled` is true selected, and **Run project rules** runs the selection. Each rule has `id` (unique, at most 128 characters), `name`, `a` and `b` (each `{ slots, selector }`: `slots` are slot ids of `open.federation`, `selector` an IFC type selector: `\|`-separated alternatives, each `*` or an IFC type name with an optional leading `!` (exclude) and trailing `*` (prefix), such as `*`, `IfcBeam\|IfcColumn` or `!IfcSpace`; `b: null` checks side A against itself), `mode` (`hard` or `clearance`), `tolerance` (metres, 0 to 1, used instead of the panel's tolerance), `clearance` (must be `null` in `hard` mode and a finite value greater than 0 and at most 10 metres in `clearance` mode), `reportTouch`, `severity` (`critical`, `major`, `minor`, `info`) and `enabled`. A rule reaches only the slots it names; a side without slots matches nothing. A run of selected rules that name a slot with no loaded geometry is refused, naming the slot, rather than reported as clean. The rules hold for the page only and do not change the user's own presets. A malformed rule refuses the configuration. Older viewers ignore it. |
| `host.origin` | The exact origin of the page that embeds the viewer (`https://…`, or `http:` for `localhost`, `127.0.0.1`, `[::1]`; no path, no trailing slash). The viewer then talks to that page with window messages: see [Talking to the embedding page](#talking-to-the-embedding-page). `host.clashRuns` is `on-submit` (default) or `every-run`. |

Members this version does not know are ignored, so a configuration written for a newer viewer still loads. Members it does know are checked strictly: a malformed `server` or `open` refuses the whole configuration, like any other invalid member.

The hash selects a stored result; it does not grant access to it. Decide who may read a result where `server.url` is served, on every request (see the processing server guide, "Opening a stored result without the file"). With no configuration every feature is on and the viewer behaves as it always has.

What cannot be switched off is the baseline: the 3D view and its navigation, selection, the model tree, the properties panel, search, visibility and isolation, the command palette and settings.


## Opening a federation

```json
{
  "version": 1,
  "server": { "url": "/v1/viewing/processor" },
  "open": {
    "processedModel": { "sha256": "a91f9cf15d3f70fdd707d8567b5ade051e706af3a807367fa23fc9813f31d96a", "bytes": 18587273, "name": "Haus A.ifc" },
    "federation": {
      "id": "workspace-7",
      "slots": [
        { "slot": "arch", "label": "Architecture", "sha256": "a91f9cf15d3f70fdd707d8567b5ade051e706af3a807367fa23fc9813f31d96a", "bytes": 18587273, "name": "Haus A.ifc", "visible": true },
        { "slot": "struct", "label": "Structure", "sha256": "5e0c4b0b2f1b6f1f7d3c5f0c5b8e0f2a9d1c3e5f7a9b1d3f5e7a9c1e3f5a7b9d", "bytes": 9112004, "name": "Tragwerk.ifc", "visible": false,
          "transform": [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 12.5, 0, 0, 1] }
      ]
    }
  }
}
```

Every slot opens from the processing server by hash, like `open.processedModel`: no IFC reaches the browser. The first slot loads as the primary model. The others start once it and its properties have loaded (or failed), at most two at a time, in slot order; the progress bar counts the models opened. The processing server shifts each file's large coordinates on its own, so slots of one georeferenced project often arrive with different shifts; each slot is moved into the frame of the models already open (flat and GPU-instanced geometry alike), so they line up as their coordinates say. Each one registers in its own ID range together with its properties, so selection, properties, picking, hide and isolate, section planes, clash input and BCF viewpoints work across the slots as they do for local files federated by hand.

A slot that cannot be opened (not stored, no access, server busy, or its properties not available yet) is listed as failed with its reason, next to the models that did load, and never stops the other slots. Its row in the model list offers Retry, which loads that slot again; the load card shows only the latest error. Retrying a failed primary opens the whole federation again, because the primary replaces the scene. A primary whose properties do not arrive keeps its geometry, its details are marked as failed, it is listed with Retry, and the other slots still load. A slot's Retry waits for a free place among the two concurrent loads. Opening another model or another federation replaces the federation, also while its primary is still loading: slots that had not started do not start, and a replaced federation adds nothing to the new one.

`transform`, when present, is 16 finite numbers: a 4x4 matrix, column-major, in metres, with Z up, in the slot model's own IFC world frame (its project coordinates). The heading turns about that frame's origin, 0,0,0 in the IFC file, whatever origin shift the processing server or the viewer applies to keep large coordinates precise; the viewer converts it into its own frame. The viewer places models by a heading about the vertical axis and a translation, so the matrix must be exactly that: a rotation about Z (no tilt, scale, mirroring or shear) followed by a translation, bottom row `0 0 0 1`, to within 1e-6. Any other matrix refuses the configuration. The placement is the model's starting position, not a move the user can undo; the user can still reposition the model. A slot the viewer already places by its own georeference (its map conversion aligns it onto the first georeferenced model) keeps that placement and ignores `transform`, with a console warning: the georeference and the matrix would each claim to place it.

Viewers older than this member ignore `federation` but refuse an `open` without `processedModel`. To keep them working, send `processedModel` too (for example the first slot's model): they open that one model, and this viewer opens the federation.

## Saved views

A saved view is plain JSON. The host keeps it; the viewer shows it and hands it back.

```json
{
  "version": 1,
  "camera": { "projection": "perspective", "position": [41.2, -18.7, 12.5], "direction": [-0.62, 0.71, -0.33], "up": [0, 0, 1], "fieldOfView": 55 },
  "models": { "visible": ["arch", "struct"] },
  "hidden": [{ "model": "struct", "globalId": "1hOSvn6df7F8_7GcBWlRGQ" }],
  "isolated": [{ "model": "arch", "globalId": "0K7w7JN4X3Ae9wq8z_zF2v" }],
  "section": { "planes": [{ "location": [0, 0, 3.2], "direction": [0, 0, 1] }] }
}
```

| Member | Meaning |
|---|---|
| `camera` | `projection` is `perspective` or `orthographic`. `position`, `direction` and `up` are in the IFC world frame of the loaded models: project coordinates in metres, Z up, as in a BCF viewpoint; `direction` need not be unit length (the viewer normalises it). `fieldOfView` (degrees, perspective; 60 when omitted) or `viewToWorldScale` (the view height in metres, required for orthographic). |
| `models` | `visible`: the model ids shown; `hidden`: the model ids hidden. A model id is a federation's slot id, or `processed:<sha256>` for a single processed model, so it is the same every time the model opens. A loaded model in neither list keeps its visibility, so a slot that was not loaded when the view was saved is not hidden on reopen. Without `hidden` (views from before it existed) every loaded model not in `visible` is hidden. Omitted: model visibility stays as the federation's `visible` flags left it. |
| `hidden` | Elements hidden. `globalId` is the IFC GlobalId; `model` is the id of the model it belongs to, always written because discipline models may share a GlobalId. An element resolves only in the model it names, never in another; when that model is not open (a slot failed or never started) it is skipped. An element without `model` (older views) resolves only when exactly one open model has that GlobalId. Omitted: nothing is hidden. |
| `isolated` | When present, only these elements are shown. When none of them is loaded (their slot failed), isolation is skipped and reported (`isolationSkipped`) rather than hiding everything. Omitted: nothing is isolated. |
| `section.planes` | Clipping planes, as BCF clipping planes: the side `direction` points to is cut away. Omitted: no section. |

Up to 200,000 elements or model ids per list and 64 planes. A model id or GlobalId has at most 128 characters, counted in code points as the JSON Schemas count them (an emoji is one, not two). Lists are read by index: a list with a hole (a sparse array) refuses the view. Unknown members are dropped.

Applying a view reports what it did: `applied` (`models` whose visibility it set, how many elements it `hidden` as named and `isolated` once assemblies expand to their parts), `missingModels` (model ids it names that are not open), `missingElements` (how many elements resolved to nothing) and `skippedElements` (the first 100 of them, each with its list and reason: `model-not-loaded`, `not-in-model` or `ambiguous`), plus `isolationSkipped` when no isolated element resolved.

A view in `open.view` is applied once every model of the request has loaded or failed, after the load's own camera fit, so the fit does not replace it. When some slots of a federation failed or never started, the view is applied to the slots that loaded; the others keep their failure row and Retry, and a slot loaded later by Retry does not move the camera again. A host that talks to the viewer through window messages gets the outcome as a `start-view` message (`complete`, `partial` with `missingSlots`, `dropped`, `failed` or `refused`). A file the user opens before then, whether it replaces the models or joins them, or another `openProcessedModel`, drops it.

An entry that mounts the viewer itself has the same calls on the handle `mountViewer` returns:

- `applyView(view)` shows a view, after any load in progress has settled, and resolves with `{ missingModels, missingElements }`. It rejects on a malformed view, before changing anything.
- `captureView()` resolves with the current view in this shape.
- `onViewSaved(listener)` registers a listener and returns its unsubscribe. While one is registered, the View tab shows **Save view**; choosing it calls every listener with `{ ok: true, view, unnamedElements }`, or `{ ok: false, error }` when the view could not be read (for example when the code that reads it could not be loaded) or would not apply again (more than 200,000 named hidden or isolated elements; the viewer then names the list in its failure message). Only for `ok: true` does the viewer say the view was handed over for saving, not that it was saved: storing it is the host's, which may still ask the person for a name, or refuse. `captureView()` returns the view as it is, without that limit.

## Clash runs and decisions

`onClashRunComplete(listener, options)` hands the host each clash run as `{ ok: true, document, documentV2? }`, with the viewer's review decisions on their findings. `document` is a version 1 run document (`@ifc-lite/clash`, `CLASH_RUN_DOCUMENT_JSON_SCHEMA`), as it always was; an Ignored decision appears there as plain `accepted`. `documentV2` is the same run as a version 2 document, present only when a decision carries a disposition: an Ignored decision is visible only there (`review.disposition: 'ignored'`, `getClashRunDocumentV2JsonSchema()`). The window-message bridge sends `documentV2` when there is one, else `document`; read both with `validateAnyClashRunDocument`. With `options.delivery: 'on-submit'` a run is delivered only when the user chooses **Submit to host** in the clash panel, which is shown while such a listener is registered; the default `'every-run'` delivers every finished run.

Each clash can be marked open, resolved, accepted or ignored. Ignored is not a status of its own: it is `status: 'accepted'` with `disposition: 'ignored'`, so a reader that knows only the three statuses sees an accepted clash. `onClashDecision(listener, options)` calls the listener on every decision with `{ legacyKey, review, attribution, findings, run }`: `review` is the status, the `disposition` when there is one, the optional comment and the time, and `findings` lists the `id` and slot-qualified `key` of the matching findings in the latest run document delivered with the same `options` object (pass the object you gave `onClashRunComplete`). A decision is never attributed to an earlier run: `attribution` is `run` when the current run's document is the one the host was handed (then `findings` and `run` name it), `run-pending` when a newer run is on screen whose document the host does not have yet (being built, or an `on-submit` run not submitted), and `no-run` when no document is current; in the last two cases `findings` is empty and `run` is null. A decision set back to open with no comment is delivered too, so the host can clear its copy. The viewer keeps one decision per `legacyKey`, so when a GlobalId pair repeats across slots one decision covers every finding listed in `findings`. When the latest run's document could not be built, `findings` is empty and `run` is null rather than naming an older run. To show stored decisions when the viewer opens again, pass them to `applyClashDecisions([{ legacyKey, status, comment, disposition }])`; they are not delivered back to `onClashDecision`.

## Talking to the embedding page

A stock build has no handle a host page can call. With `host.origin` set, the viewer exchanges window messages with the window that embeds it (the parent frame, else the opener), and only with it: messages go to exactly `host.origin`, and a message from another window or origin is ignored.

Messages from the viewer are `{ "source": "ifc-lite-viewer", "version": 1, "type", "payload" }`:

| `type` | `payload` |
|---|---|
| `ready` | `{ clashRuns }`, once the viewer has mounted. |
| `start-view` | How `open.view` went: `{ state: "complete" \| "partial", missingSlots, missingModels, missingElements }`, `{ state: "dropped" }` (another model was opened first), `{ state: "failed", error }`, or `{ state: "refused", reason }` with `reason` `webgpu-unavailable` (the browser cannot render, so no load started; a later Retry does not apply the view) or `invalid-view` (the view is not in a shape this viewer reads; `error` says why, and the models open without it). |
| `view-saved` | `{ ok: true, view, unnamedElements }` when the user chooses **Save view** (`unnamedElements`: hidden or isolated elements left out for lack of a GlobalId), or `{ ok: false, error }`. |
| `clash-run` | `{ ok: true, document, missingSlots }`: a run document, slots pinned to the federation's `slot` and `sha256`; `missingSlots` are configured slots the run did not cover (failed or not started). Sent when the user submits the run, or after every run with `clashRuns: "every-run"`. |
| `clash-decision` | `{ legacyKey, review, attribution, findings, run }`, as `onClashDecision` delivers it. |
| `reply` | `{ id, ok, result }` or `{ id, ok: false, error }`, answering a request. |

Requests to the viewer are `{ "target": "ifc-lite-viewer", "id", "type", "payload" }`. `id` is a non-empty string or a number and is echoed in the reply. Every request is checked before anything runs: a missing or malformed `id`, an unknown `type` or a payload of the wrong shape gets an error reply, never an empty default. `type` is `apply-view` (payload: a saved view; result: the apply report above), `capture-view` (no payload; result: the current view) or `apply-clash-decisions` (payload: `[{ legacyKey, status, comment?, disposition? }]`; result: `{ written }`). Decisions are all or nothing: if any entry is malformed none is written, and the error names each bad entry.

These are protocol version 1, unchanged and now deprecated: the viewer keeps serving them for at least three months or twelve weekly releases after version 2, and logs a console warning the first time a version 1 request arrives.

### Version 2: a handshake and a private port

New hosts use [`@ifc-lite/host-protocol`](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/host-protocol#readme), the versioned contract: the message types and JSON Schemas above, `connectViewer()`, a `fakeViewer()` for tests, and recorded transcripts. The host posts `{ "target": "ifc-lite-viewer", "type": "hello", "protocol": { "major": 2, "minor": 0 } }` to the viewer window at exactly the viewer's origin, transferring a `MessagePort`. The viewer accepts it only from the embedding window at exactly `host.origin`, and answers on that port with its version and capabilities (`view.apply`, `view.capture`, `view.saved`, `clash.run`, `clash.decisions`), or refuses it there (another major, a malformed hello). A new hello replaces the open connection, whose port gets `bye`, so a host page that reloads can connect again; with `connection.resume` (protocol 2.1) the reloaded page also gets the events its previous page missed, when it names where that page left off (see the package's README). The same requests, replies and events then travel on the port. A host enables a feature by its capability, never by comparing versions; a minor release only adds. Events the host asked for go on the port instead of the window; the rest still go out as window messages.

## The feature catalogue

Every production build contains `features.json` next to `index.html`. The dev server answers the same path. It lists each switchable feature with a stable id, a group, an English label and a description of what the user loses. `translations` holds the same text in other languages by language tag (German, `de`, for every group and feature); fall back to the English text for a language it does not hold. `audience: "deployment"` marks a feature that concerns the deployment (telemetry, third-party services, links to the product) rather than the users' work, so a host can keep it to whoever runs the deployment:

```json
{
  "version": 1,
  "groups": [{ "id": "privacy", "label": "Telemetry and privacy", "translations": { "de": { "label": "Telemetrie und Datenschutz" } } }],
  "features": [
    {
      "id": "privacy.notice",
      "group": "privacy",
      "audience": "deployment",
      "label": "Privacy notice",
      "description": "The first-visit notice about the local action log and hosted analytics.",
      "translations": { "de": { "label": "Datenschutzhinweis", "description": "Der Hinweis beim ersten Besuch zum lokalen Aktionsprotokoll und zur Analyse." } }
    }
  ]
}
```

Read the catalogue from the viewer build you serve and render your switches from it. Do not hardcode ids: the build you serve is the one that knows which features it can hide. An id is never renamed or reused once shipped.

The source of the catalogue is `apps/viewer/src/lib/features/catalogue.ts`, its German text `catalogue.de.ts`.

## Handing the configuration to the viewer

### Stock build: a URL

Build the viewer with `VITE_VIEWER_CONFIG_URL` set to a path on the origin that serves it:

```bash
VITE_VIEWER_CONFIG_URL=/api/viewer/config pnpm --filter @ifc-lite/viewer build
```

The viewer fetches that URL once before it mounts:

- Same origin only. A URL on another origin is refused without a request, and a redirect to another origin is not followed.
- Sent with the user's session (`credentials: 'same-origin'`), so the endpoint can answer per user.
- The page's `context` query parameter is forwarded. `/viewer/?context=abc` asks `/api/viewer/config?context=abc`, which lets the host say what the page is for.
- The answer must be JSON in the shape above.

The request starts before the viewer's code has loaded, so the two overlap. If it fails for any reason (network, no answer within 15 seconds, a status other than 2xx, a body that is not JSON, the wrong shape), the viewer does not start. It shows an error with a reload button (in English if even the translations cannot load). If the viewer's own code fails to load, for example after a new deployment, the boot watchdog in `index.html` reloads the page, at most twice; when that budget is spent, a screen says the viewer could not be loaded. It never falls back to showing everything, because a deployment that restricts features must not expose them when its configuration endpoint is down.

### Your own entry: an object (source checkout only)

A host that builds `apps/viewer` **from source** with its own entry file passes the same object. `@/bootstrap` is an internal Vite path alias inside `apps/viewer` (`apps/viewer/src/bootstrap.tsx`), not a published npm package; stock deployments should use `VITE_VIEWER_CONFIG_URL` and `@ifc-lite/host-protocol` above instead. An invalid configuration throws instead of starting with everything on.

```ts
import { mountViewer } from '@/bootstrap';

mountViewer(document.getElementById('root')!, {
  config: { version: 1, features: { default: 'all', disable: ['privacy.analytics'] } },
});
```

The feature set is fixed for the lifetime of the page.

GPU tessellation is experimental and off by default. For a local trial, set `?perf.gpuTessellation=1` or pass a comma-separated list from `analytic-extrusion`, `arbitrary-extrusion`, `swept-disk`, `revolved` and `surface-sweep`. A model product whose representation includes a class outside the list is meshed on the CPU. Classes follow the profile type: extrusions of parametric profiles such as rectangles or circles need `analytic-extrusion`, and those that fail its precision check are written as arbitrary extrusions, so they also need `arbitrary-extrusion`. Set `?perf.gpuTessellation=0` to disable the trial, or supply `gpuTessellation: false` in the deployment configuration to override local settings.

When you compare models, the viewer computes canonical CPU geometry fingerprints on demand for products rendered on the GPU. This lets Compare match a GPU-rendered revision against a CPU-rendered revision using the same geometry evidence.

`mountViewer` also takes `sourceProviders`, a list of extra cloud storage provider factories. One that throws or is refused shows in the Cloud storage panel as failed to register and does not stop the other providers.

The embed viewer (`apps/viewer-embed`) does not take a configuration yet: it starts through the same runtime start with every feature on except `privacy.analytics` and `privacy.vercel-analytics`. It runs inside third-party pages, which show no IFClite privacy notice, so by design it sends no product analytics and injects no page-view script.

## Notes on individual features

- `privacy.analytics` off means the analytics client is never initialised, so no request reaches the analytics host. The opt-out setting is hidden only when `privacy.vercel-analytics` is off too, since the page-view script follows the same opt-out. `privacy.vercel-analytics` off means the hosting platform's page-view script is never injected. With both on, they start only after the first-visit notice has been shown and never for a visitor who opted out; `privacy.notice` off removes that wait, so a host that turns the notice off must inform its visitors itself.
- `edit.model` off refuses every change to a model, including changes made by a script, because the refusal sits where edit mode is entered and where a change is committed.
- `automate.extensions` off does not start installed extensions.
- `ai.ifcrender` controls the **AI Generate** and **Results** tabs in [Render](./web-viewer-controls.md#ifcrender). Both tabs also require `view.render`, `ai.assistant`, `privacy.third-party` and `export.files`. Disable `ai.ifcrender` to keep local rendering without the Gemini workflows. Gemini API is selected by default. The manual Gemini app workflow remains available without a key. API generation requires the user's own key, consent and an explicit Generate action.
- `ai.assistant` off hides every AI surface, and Flow runs get no model, so AI nodes are refused.
- `collab.sessions` also needs a collaboration server configured in the build (`VITE_COLLAB_ENABLED`).
- Turning off `files.oci-registry` or `files.sources` hides the OCI Registry setting and blocks registry links in the viewer. Where both are available, users can turn on OCI Registry in **Settings → Feature Flags**.
- `edit.placement` moves whole models and edits their georeferencing. Georeferencing is model data, so its editing also needs `edit.model`; repositioning a model does not.
- Disable `promo.year-one-film` to hide the birthday film on the empty start screen. It also requires `help.product-links` and `privacy.third-party`. The viewer contacts Vercel Blob only when someone plays the film.
- `privacy.third-party` off stops the hosted icon font (the model tree then shows one generic icon per class), map tiles, bSDD (the Properties tab, the semantic profile search and the AI agent's bSDD tools), the 3D world context and the **Layers** and **Base map** tabs of the [Site panel](web-viewer-controls.md#the-site-panel). This covers [Site context](site-context.md#in-the-viewer) in Switzerland and worldwide and the Swiss surface runoff check, also where the Properties panel shows them (see [Privacy](privacy.md#what-flows-over-the-network) for the services). It also stops the projection lookups that ask epsg.io and cdn.proj.org, and the ground heights read from Mapterhorn.
- `export.files` covers saving the model as a file, including script and extension downloads. Reports and other files that panels save (lists, BCF, IDS reports, drawings) are not covered yet.
- `files.samples` off also removes the guided tours that load the sample project when no model is open. The ribbon tour needs no model and stays.
- `files.local` off leaves models to arrive through the host: the `?model=` URL parameter keeps working, since the host controls the URL it links to. When there is no other way to open a model on the page (`files.samples`, `files.sources` and `files.federation-setup` off too, and no blank model because `edit.model` is off), the start screen shows **No model open** and asks the user to open a model from the page that brought them here.
