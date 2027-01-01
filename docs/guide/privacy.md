# Privacy

Everything the customisation system stores stays on your device: the action log, audit log and profile (flavor) library never leave your browser. The prompt overlay is stored there too; the Chat panel includes the active profile's non-empty prompt overlay in the system prompt when it can read it. The default local-file loader runs parsing and geometry in your browser. Hosted cloud imports also send source data through IFClite services for downloading or native conversion. This page covers what's stored, where, and how to inspect or clear it, plus what the hosted viewer sends over the network.

## TL;DR

- **Action log** — content-free intents (model loaded, lens applied, export run) used by the local pattern miner. Never records model content, chat content, file names, or API keys.
- **Audit log** — append-only ledger of extension lifecycle events.
- **Flavor library** — your extensions, lenses, queries, layout, settings, prompt overlay.
- **Prompt overlay** — durable notes the AI assistant sees in every chat (per flavor).

All four live in your browser's IndexedDB. None of it is sent off-device unless you explicitly export, except the prompt overlay: the Chat panel sends the active profile's overlay to your AI provider when the overlay is non-empty and available. Separately, the hosted viewer can emit anonymous, scrubbed product analytics — see [What flows over the network](#what-flows-over-the-network).

## Where data is stored

| Store | Backend | Purpose | TTL |
|-------|---------|---------|-----|
| `ifc-lite-user-content` | IndexedDB | Saved validation/comparison reports, document templates, migration originals | Until explicit deletion or browser/site-data clearing; originals have a recovery download |
| `ifc-lite-extensions` | IndexedDB | Installed `.iflx` bundles + their records | Forever (or until uninstall) |
| `ifc-lite-flavors` | IndexedDB | Flavor library + snapshots | Forever (snapshots cap at 10 per flavor) |
| `ifc-lite-extension-logs` (`action-events`) | IndexedDB (ring buffer) | Action log: pattern miner input | 50,000 events / 8 MiB rolling |
| `ifc-lite-extension-logs` (`audit-events`) | IndexedDB (ring buffer) | Audit log: lifecycle events | 10,000 entries / 10 MiB rolling |
| `ifc-lite:has-loaded-model` | localStorage | One flag hides the first-use tips after a model loads. Existing recent files count as prior use when no flag exists. No file details are stored in this flag. | Until site data is cleared |
| `ifc-lite-file-cache` | IndexedDB (plus names, sizes and times in localStorage) | The model files you opened recently, so the recent files list can reopen them without the file picker | Up to five recent files, each at most 150 MiB |
| `ifc-lite-cache` | IndexedDB | Parsed data and geometry for eligible local IFC loads of 10 MiB or more, keyed by a source fingerprint, for faster reopening | Oldest entries are evicted when space is needed |
| `ifc-lite-opfs` | Browser file storage | A second copy of the parsed data, geometry and file content of models of the same kind, for opening them again at once | Oldest copies are removed when space is needed |
| `ifc-lite-unbounded-v1` | Browser file storage | The index and geometry of very large files that are streamed from disk | Data of the files opened longest ago is removed above about 10 GiB, or when a new file needs the space |
| `ifc-lite:stored-model-lock:…` | localStorage | For each entry of `ifc-lite-cache`, the time it was stored, so the viewer knows it can tell whether a tab uses it | Until the entry is cleared or evicted, or site data is cleared |

The action and audit logs are held in an in-memory ring buffer and mirrored to IndexedDB, so they survive a reload (both are hydrated from IDB on startup). Clearing a log wipes both the in-memory copy and its persisted copy.

## Settings → Privacy

Open **Settings → Privacy** to control product analytics and inspect or clear local data. The hosted viewer sends anonymous, coarse usage and error events unless you opt out. The switch is stored in this browser and stops both explicit event calls and PostHog automatic capture. A self-hosted viewer without a PostHog key sends no product analytics.

The page also contains these local-data controls:

### Stored models

The viewer keeps prepared data of the models you open, for some of them also a copy of the file's content, so that they open faster the next time. It stays in this browser. Your own IFC files are not changed or deleted. This section shows how much space that takes and how much of it can be cleared now. **Clear stored models** asks first, with the space it will free, and then shows what was freed.

It deletes entries of `ifc-lite-cache`, `ifc-lite-opfs` and `ifc-lite-unbounded-v1`, and nothing else. Your IFC files, unsaved edits, the recent files list, settings, reviews, layers, flows and extensions stay. A cleared model is prepared again when you next open its file.

Some entries stay:

- The model is open or loading, in this tab or another one. Close it and clear again.
- It could not be checked whether another tab uses the entry. This is the case for entries of `ifc-lite-cache` that an older version of the viewer stored. Open the model once and close it, then it can be cleared.
- The browser refused to delete it, for example because a tab with an older version of the viewer has it open. The other entries are deleted anyway.

### What we store locally

A plain-English summary of the stores above — the same content as this page in short form.

### Action log

Shows the current size: event count + byte size. Two buttons:

| Button | What it does |
|--------|-------------|
| **Export JSON** | Downloads a JSON snapshot you can audit / archive. Includes every event with timestamp, intent, and content-free parameters. |
| **Clear** | Wipes the action log. Confirms first. Suggestions reset until the miner builds up new patterns. |

### Prompt overlay

Per-flavor durable notes the AI assistant sees in every chat for that flavor. Used for stable preferences ("Always export CSV with semicolon separators", "Default lens for IfcWall: by-fire-rating").

| Field | Notes |
|-------|-------|
| Textarea | Markdown content. Capped at ~4000 tokens (~16 KB). Excess is truncated client-side on save with a `[truncated]` marker. |
| **Extract from chat** | Scans the current session transcript for stable preferences and proposes them (see [Memory extractor](#memory-extractor) below). |
| **Save overlay** | Persists to the active flavor. |

## What the action log records

The action log uses a content-free vocabulary defined in `packages/extensions/src/log/types.ts`. Each event is `{seq, ts, intent, params, success, durationMs?}`. The full intent + param shape:

| Intent | Params | What's recorded |
|--------|--------|-----------------|
| `model.load` | `schema`, `entityCount`, `sizeBytes` | Schema string, integer counts |
| `model.unload` | — | No params |
| `query.run` | `type`, `resultCount` | IFC type name, integer count |
| `lens.apply` | `id` | **Hashed** lens id (djb2 → `lens-` plus 8 hex chars) — user-named lenses don't leak |
| `lens.clear` | — | No params |
| `export.run` | `format`, `entityCount` | Format label, integer count |
| `script.execute` | `templateId`, `durationMs` | Optional template id, ms duration |
| `chat.message` | `intent` | Coarse classifier output — `authoring` / `query` / `one-shot` / `fork` |
| `extension.{install,uninstall,enable,disable}` | `id` | Extension id |
| `flavor.{activate,export,import}` | `id` or `{}` | Flavor id where relevant |
| `selection.change` | `count` | Integer selection count |
| `section.apply` | — | No params |
| `view.change` | `mode` | `'2d'` or `'3d'` |

What is **never** in the log:

- Model content, GlobalIds, property values
- Chat message text
- File names or file paths
- API keys or credentials
- User identifiers (the system doesn't have any)

## Memory extractor

Settings → Privacy's **Extract from chat** button runs a rule-based scanner over your current session transcript. It looks for stable preferences (sentences starting with `Always`, `Never`, `I prefer`, etc.) and proposes them as overlay additions.

The extractor is **privacy-first by design**:

- **Drops anything matching the blocklist.** GUIDs, file paths, email addresses, API key fragments, long alphanumeric blobs, and any phrasing with 2+ numeric tokens get filtered out. Borderline cases are dropped silently — the UI never says "we couldn't redact this".
- **Drops modal-verb noise.** "I will always check" doesn't extract; only direct preferences do.
- **Rule-based, not LLM-driven.** No round trip to a model. The extractor runs entirely on your device.
- **Always reviewable.** Every proposal lists its confidence + lets you discard before saving.

A caveat banner sits above the proposal list: "Rule-based scan — review each line before saving. The extractor uses a heuristic blocklist; it is not a guarantee that no content slips through." Only your own messages are scanned, and at most 6 proposals are shown. The user is the final filter.

## What flows over the network

The customisation system itself does not make network calls. The default local-file loader parses and renders files in your browser without uploading them. Opening a hosted cloud source downloads source data through IFClite services, and native Autodesk conversion runs on a server. Attaching model content to an AI chat message sends that content to your chosen provider. The following surfaces send data over the network.

1. **Hosted viewer analytics.** The hosted viewer at ifclite.com, including its `/mcp` pages, can send exactly these, and nothing else of its own accord:

   | What | Service | When | Switched off by |
   |------|---------|------|-----------------|
   | Product usage and error events (below) | PostHog | After the first-visit notice, unless you opted out | **Opt out of product analytics**; host: `privacy.analytics` |
   | Page-view counts (cookieless): the page address without query string or hash, and on the first page view the referring address when it is another site | Vercel Web Analytics | After the first-visit notice, unless you opted out | The same opt-out; host: `privacy.vercel-analytics` |
   | An error report you choose to make | IFClite report service | When you open the report form, check for an existing issue, or send the report (see below) | Not opening the form |

   As with any web request, Vercel and PostHog also receive your IP address and browser user agent with each request.

   At build time, not in your browser, the production build uploads the viewer's JavaScript source maps to PostHog (`scripts/vercel-build.sh`) so error stack traces can be read. They contain the viewer's own code, never user data.

   All of this lives only in the viewer app (`apps/viewer`). The published npm packages (`@ifc-lite/*`) contain no analytics code at all, and a viewer you build yourself with no PostHog key configured (`VITE_POSTHOG_KEY` / `VITE_POSTHOG_HOST`) sends nothing to PostHog.

   **Before the notice and after an opt-out.** Neither PostHog nor the Vercel script is started before the first-visit notice has been shown in this browser, so no analytics identifier is created or stored and nothing is sent before you have been told about the opt-out. The notice appears in the viewer and on the `/mcp` pages. Events that happen before it are held in the page's memory only, at most 100 of them. This includes a model opened from a link, an error the viewer reports, and an uncaught error or unhandled promise rejection during start-up. Once the notice has been shown they are sent, unless you opt out first, in which case they are dropped. Usage events keep their original time. Error events are sent with the time of sending, carry the original time as the `held_at` property and are marked `held_before_notice`. The PostHog library itself is only downloaded at that point, from the viewer's own site. When you have opted out, PostHog is not loaded or started at all on later visits (no request to PostHog), and whatever PostHog stored earlier in this browser (every `ph_` entry in local storage, session storage and cookies) is deleted; the Vercel script is not injected. Switching the opt-out on in an open tab stops every capture at once, drops held events and deletes the same stored entries. Other open tabs of the viewer in the same browser do the same as soon as they see the change. A notice shown in another tab is not passed on to tabs that are already open: such a tab starts its analytics when it shows the notice itself, or on its next page load. A host that switches the notice off (`privacy.notice`) informs its visitors itself, so its analytics do not wait for it. The embed viewer (`apps/viewer-embed`), which runs inside other sites' pages, sends no product analytics and injects no page-view script.

   **What PostHog may record.** The viewer's PostHog configuration (`posthogInitConfig` in `apps/viewer/src/lib/analytics-start.ts`) switches off, in code and regardless of the PostHog project's settings: session recording, autocapture, heatmaps, rage-click and dead-click capture, console log capture, web vitals, surveys, product tours, conversations and experiments. The PostHog project's settings cannot switch any of them back on: for each, the client setting wins, and the console-log extension is left out of the SDK. Unhandled errors may be captured as error events; they pass through the same scrubber as every other event. PostHog keeps a random identifier in this browser (a cookie, local storage, and session storage for the current tab and window) so events from one visit can be grouped; it is not linked to a name, email or account.

   What it records: coarse product events such as `viewer_session_started`, `ifc_model_loaded` (schema string and integer counts/sizes), `export_completed`, `ids_validation_completed`, `clash_detection_run`, `lens_applied`, tour progress, AI chat turns (`ai_chat_message_sent` and `ai_chat_response_completed`: built-in or own-key provider, the model family from the viewer's fixed model list, the turn kind, message and attachment counts, the outcome (success, error or aborted), a coarse error class, latency and time to first token; never the prompt, the response, an attachment or the provider's error text), `stale_reload_resumed` (after the viewer reloads onto a new version: how many open models were reopened automatically and how many the user was asked to open again, counts only; the file names stay in the tab's own session storage), UI interaction events (`command_executed`, `panel_opened`, `panel_replaced`, `tool_activated`, `tool_exited`, `view_reset`, `error_shown`, `file_open_rejected`, `onboarding_surface`: which command, panel, tool or surface was used, as fixed ids only; opens the app makes by itself are not counted), further feature events of the same coarse kind (for example `export_failed`, `bcf_topic_created`, `bcf_exported`, `model_compare_run`, `drawing_exported`, `georeference_set`, `script_run`, `solar_analysis_run` and the other tour steps), load and render performance figures (`viewer_boot`, `ifc_inspect` and `ifc_navigate` timings, and `viewer_render_stats`: file size in MB, draw-call, batch and GPU-memory counts), Gaussian-splat capture diagnostics from closed vocabularies and size buckets (`gaussian_capture_load`, `gaussian_capture_device`), and crash/error reports tagged with the build version for regression triage. `viewer_session_started` marks consenting viewer sessions, including those that load no model. Events are anonymous by default (PostHog `person_profiles: 'identified_only'`, no autocapture, no page-view capture; PostHog's page-leave event `$pageleave` is captured). Session recording is switched off in code (see above). The client still passes its replay network settings as a second safeguard: request and response bodies and headers would not be recorded, and report-upload requests and signed storage URLs would be dropped from a replay's network log (`apps/viewer/src/lib/analytics-start.ts`, `apps/viewer/src/lib/analytics-report-privacy.ts`).

   What it never records: every event passes through a `before_send` scrubber (`apps/viewer/src/lib/analytics-scrub.ts`) that strips any property whose key looks like a file name, model name, title, path, comment, query, or property/pset name; redacts string values that look like a file path or a model file name; and removes the query string and hash from URLs (keeping only the route). The UI interaction events are held to a stricter allowlist (`apps/viewer/src/lib/analytics-ui-events.ts`): any property not declared for the event, and any value that is not a plain id, is dropped. Model content, GlobalIds, property values, and file names never leave the browser through analytics.

   **Error reports.** The viewer contacts the report service only for a report you choose to make. Opening the report form starts a report-service session (a secure cookie; nothing about the error is sent yet). **Check for an existing issue** sends the ID of the one captured error event and the build version, to find a matching GitHub issue. An error that happened before the first-visit notice was held in the page, not yet captured by PostHog, so it has no event ID: **Check for an existing issue** is not offered for it, but you can still send it as a new report. The viewer does not assign held errors an ID of its own, so they keep PostHog's suppression rules and rate limits for error events. **Send report** creates the report from the text you reviewed and, if you attached a model, uploads it, then submits. Reopening a saved report reads its status. The report does not carry the analytics session ID, and no event or session ID is ever published. Reports that the report service stored before this change had their session ID removed when the service next started; database backups taken before then still contain it until the backups expire.

   First visits send nothing until the notice has been shown and the visitor has not opted out. Held usage events then arrive with their original times (error events with `held_at`), but a visit that ends before the notice (about 3.5 seconds into the viewer) sends nothing at all. So first-visit sessions that leave within those seconds are missing from the counts below, and cohorts that span the change that introduced the notice gate are not comparable with earlier ones.

   To measure the first-run charter (#5614), use a PostHog SQL insight grouped by `$session_id`: count distinct sessions with `viewer_session_started` as the denominator and those with `ifc_model_loaded` as the numerator. Measure over a 30-day window: keep only sessions whose first `viewer_session_started` has `timestamp >= now() - INTERVAL 30 DAY`, and count their `ifc_model_loaded` and tour events from the same sessions; without that filter the query counts all time. Several tabs or reloads can send start events for one session, so count distinct IDs rather than raw events. For tour noncompletion, group `tour_started` and `tour_completed` by `$session_id` and `tour_id`, and count starts without a completion after at least 30 minutes without captured activity. Filter cohorts by the start event's `app_build_sha`; later events can come from a newer deploy. Sessions opted out before capture are absent; opting out later stops future events but does not erase earlier events. Do not use PostHog's page-view-based web analytics session count for this viewer, because page-view capture is disabled.

2. **Chat with the AI assistant.** When you send a message in the Chat panel, your prompt + the (cached) system prompt (which includes the active profile's prompt overlay when it is non-empty and available) + any attachments + recent conversation goes to your chosen provider (Anthropic / OpenAI), either through the BYOK direct flow or the proxy. Attachments can include model content (GlobalIds, property values, selected entities), so attaching model context to a chat message deliberately sends that content off-device to the provider. The chat panel's existing privacy notes apply.

3. **Extension code with `network.fetch:<host>` capability.** An extension can ONLY make fetches you explicitly grant during install. The capability is host-scoped — `network.fetch:api.example.com` cannot reach any other host. Network egress is red-tier in the Capability Review screen; you have to type `approve` to grant it.

4. **Hosted cloud storage sources.** Signing into Autodesk, Dropbox or OneDrive authorizes the configured IFClite gateway to read data from your vendor account. The gateway handles account identity, project/file references and downloaded model bytes. Native Forma resources are converted on the Autodesk gateway; Data Exchange conversion also sends the initiating user's delegated token and source reference to the authenticated Windows worker. The resulting IFC or IFCX then loads through the viewer's browser loader.

   Vendor passwords are entered on the vendor's sign-in page. IFClite keeps delegated access and refresh tokens in backend memory; the browser receives a secure HttpOnly session cookie. Gateways use temporary artifact files while preparing and delivering imports, with deletion on completed, cancelled or expired jobs. Unclaimed prepared results expire after two minutes and active jobs are bounded to fifteen minutes. Sign-out or gateway restart ends the IFClite session. See [Cloud storage](cloud-sources.md) for consent, source access and deployment details.

5. **Third-party map and geodata services.** Some viewer features ask services outside the deployment directly from the browser. As with any web request, each service also receives your IP address. A deployment turns off everything in this item with the `privacy.third-party` feature.

   | Feature | Services | When, and what is sent |
   |---------|----------|------------------------|
   | Icon font | Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`) | When the page loads. Nothing about the model. |
   | Location map | CARTO (`basemaps.cartocdn.com` and its tile servers) | When the map in the Location tab, the Properties panel or the sun study is shown. The map tiles show the area around the model. |
   | Place search | OpenStreetMap Nominatim (`nominatim.openstreetmap.org`). The 3D globe with Photorealistic tiles uses Google through Cesium ion instead. | When you search for a place. The text you type. |
   | Ground height | Mapterhorn (`tiles.mapterhorn.com`) | When the viewer suggests a ground height for a model or a picked place. The terrain tiles covering the point. |
   | Coordinate systems | epsg.io and `cdn.proj.org` | When a model needs a coordinate system or datum grid that the viewer does not carry. The EPSG code or the name of the grid file. |
   | 3D World, base map and 3D globe | By default: Mapterhorn (`tiles.mapterhorn.com`), OpenFreeMap (`tiles.openfreemap.org`), Overture Maps (`stac.overturemaps.org`, `overturemaps-us-west-2.s3.us-west-2.amazonaws.com`), and OpenStreetMap (`tile.openstreetmap.org`) for **OSM Map** and the place picker. Cesium ion (and Google 3D tiles through it) only when you keep your own token. Your own server for the two **Custom** choices. See the list below. | When the 3D World or the globe is open. The tiles show the area you look at. |
   | **Photorealistic** in the 3D World, only if the site offers it | Google (`tile.googleapis.com`) | After you choose it on the page. The tiles show the area you look at. |
   | Surroundings in **Solar analysis** | Overpass (`overpass-api.de`) and terrain tiles on AWS (`s3.amazonaws.com`) | When you choose **Load surroundings** or **Refresh surroundings**. Overpass receives the site's coordinates and the radius. It is not asked when you supply a local OSM file. |
   | [Site context](site-context.md) and Surface runoff in Switzerland | Federal geodata services (`geo.admin.ch`) | When you use their load, drape or run controls. The site centre and radius, or the box the flood check reads. |
   | Optional **Site plan** in Switzerland | OpenFreeMap (`tiles.openfreemap.org`) | When you select the plan and load. Tile addresses cover a box around a grid cell at least 100 m wide. The precise centre stays in the browser for this layer. |
   | Site context outside Switzerland | See the lists below | When you load it. A box around the site. |
   | Satellite images in the 3D World, only if the site has set them up | Esri (`basemapstyles-api.arcgis.com`, `ibasemaps-api.arcgis.com`) | When the 3D World is on, close to a place without open sharp images. The images show the area you look at. |

   None of these requests carries a model file, a property value or a GlobalId. bSDD lookups go through the deployment's `/api/bsdd` proxy, and the same feature turns them off.

   The **3D World** asks these services while it is on, for the area you look at:

   - terrain, and satellite and aerial images: Mapterhorn (`tiles.mapterhorn.com`)
   - streets, where there are no sharp images: OpenFreeMap (`tiles.openfreemap.org`)
   - satellite images instead of the streets, only if the site has set them up: Esri (`basemapstyles-api.arcgis.com`, `ibasemaps-api.arcgis.com`). Esri also receives the address of the site, and handles the requests under its own [privacy statement](https://www.esri.com/en-us/privacy/overview)
   - buildings around the model: Overture Maps (`stac.overturemaps.org`, `overturemaps-us-west-2.s3.us-west-2.amazonaws.com`), for a box around the grid cell the site lies in
   - the base map **OSM Map**, and the globe for picking a place: OpenStreetMap (`tile.openstreetmap.org`)

   If the site offers **Photorealistic** and you choose it, the 3D World asks Google (`tile.googleapis.com`) for its picture instead of these services, for the area you look at. Google also receives the address of the site, and handles the requests under its own [privacy policy](https://policies.google.com/privacy). Nothing is asked of Google before you choose it. The choice is not stored: a reloaded page starts without Google. Nothing measured on Google's surface is kept, and no viewport image is exported while it is shown. The ground height under the model still comes from Mapterhorn. The free monthly allowance counts for the site operator's whole Google billing account, so Google may stop at the operator's limit. When Google cannot be shown, the services above are asked again.

   A search for a place sends your search text to Nominatim (`nominatim.openstreetmap.org`), or to Google through Cesium ion when **Photorealistic** tiles are selected and your saved token is active. A custom base map or tileset asks the address you entered. Cesium ion is asked for nothing, unless you [keep a token of your own](exporting.md#keep-a-token-for-the-3d-world) in this browser; then terrain, images and buildings come from your ion account, and photorealistic tiles from Google through it.

   Outside Switzerland, Site context loads its [worldwide surroundings](site-context.md#worldwide-surroundings) from the services the site and the chosen layers call for:

   - worldwide terrain, and the ground under worldwide buildings: Mapterhorn (`tiles.mapterhorn.com`), or Microsoft Planetary Computer (`planetarycomputer.microsoft.com`, `elevationeuwest.blob.core.windows.net`) when Mapterhorn cannot be read
   - For New York City sites with NAVD88 heights, the browser asks USGS 3DEP (`elevation.nationalmap.gov`) for raster metadata and terrain. Both requests use the same rectangle derived from the site grid cell and radius, projected into UTM zone 18N and padded to pixel edges. The second includes the selected USGS raster IDs. Neither sends credentials or a referrer.
   - 3D buildings inside New York City use NYC Open Data (`data.cityofnewyork.us`) first. The browser sends the same grid-aligned box without credentials or a referrer. The city boundary check runs locally.
   - Japan: the Geospatial Information Authority of Japan (GSI, `cyberjapandata.gsi.go.jp`) is asked for [terrain tiles](site-context.md#japan-gsi-terrain) before the worldwide terrain services. The requests name the zoom 14 tiles that cover the box, without credentials or a referrer. The ground under worldwide buildings still comes from the worldwide services above unless you load complete terrain first
   - worldwide buildings: Overture Maps (`stac.overturemaps.org`, `overturemaps-us-west-2.s3.us-west-2.amazonaws.com`)
   - Netherlands: 3DBAG (`archive.3dbag.nl`) and terrain via PDOK (`service.pdok.nl`)
   - France: IGN Géoplateforme (`data.geopf.fr`)
   - Berlin: the state's geodata service (`gdi.berlin.de`)
   - Montréal: Ville de Montréal open data via Données Québec (`donnees.montreal.ca`, CC BY 4.0), currently degraded in the direct browser viewer until a same-origin download transport (`montreal-download-transport`) is configured for its 302-redirected 2020 LoD2 and 2015 MNT archives
   - Helsinki: City of Helsinki (`kartta.hel.fi`)
   - England: Environment Agency terrain, and its surface model to measure buildings that have no recorded height, on Source Cooperative (`data.source.coop`). Both are requested for the same area
   - Austria: terrain of the Bundesamt für Eich- und Vermessungswesen, and its height grid, one file for the whole country (`data.bev.gv.at`)
   - Prague: IPR Praha open data (`iprpraha.maps.arcgis.com` metadata and `www.arcgis.com` sheet downloads, CC BY 4.0 `data base © IPR Praha`), currently degraded in the direct browser viewer until a same-origin download transport (`prague-download-transport`) is configured for its 302-redirected SM5 GML sheets

   The requests for terrain, buildings and site plan go out only when you choose **Load site context**, **Load Estimated 3D** or **Load Flat 2D**, or open a context source file. A panel request names a box around the site, or the map tiles and file ranges that cover it. The box depends only on the radius and on the grid cell the site lies in. The cell is at least 100 m wide and the same for every source and radius, so the requests do not carry the building's exact position, not even together. No model file, property value or GlobalId is sent. The `privacy.third-party` feature turns this off as well. A deployment can replace the two worldwide sources with its own service (`VITE_ELEVATION_SERVICE_URL`, `VITE_FOOTPRINT_SERVICE_URL`).

   **Aerial images.** Worldwide terrain shows official aerial images in the **Natural** style. They are requested when you pick that style, when you click **Show official aerial images** on the terrain's card, and when terrain loads while the style is selected. The image comes from the service whose area holds the terrain, and nowhere else is anything requested:

   - Netherlands: PDOK (`service.pdok.nl`)
   - Austria: basemap.at (`mapsneu.wien.gv.at`)
   - Metropolitan France: IGN Géoplateforme (`data.geopf.fr`)
   - Spain: Instituto Geográfico Nacional (`www.ign.es`)
   - Berlin: the state's geodata service (`gdi.berlin.de`)
   - United States without Alaska: USGS The National Map (`basemap.nationalmap.gov`)

   These requests name the map tiles that cover the loaded terrain. Terrain loaded from the panel covers the box described above, so its images do not carry the building's exact position either. Terrain opened from a file can have any extent, and its images are requested for exactly that extent: a file cut closely around a building shows the service where the building is. The `privacy.third-party` feature turns the images off as well.

   **Site plan** is off by default in Switzerland, where it asks only OpenFreeMap for plan layers. Elsewhere it is on by default and asks these services for streets, railways, water, bridges, trees, vegetation and, in the Netherlands and Helsinki, building outlines. The panel names them under **Data** below the checkbox before you load:

   - every site: OpenFreeMap (`tiles.openfreemap.org`), which serves OpenStreetMap data, for whatever the services below leave out
   - Netherlands: Kadaster BAG and BGT via PDOK (`api.pdok.nl`)
   - France: IGN Géoplateforme (`data.geopf.fr`), and for sites in and right beside Paris the city's tree inventory (`opendata.paris.fr`)
   - Berlin: the state's geodata service (`gdi.berlin.de`)
   - Helsinki: City of Helsinki (`kartta.hel.fi`)
   - Vienna: Stadt Wien (`data.wien.gv.at`)

   Outside Switzerland, sites within a few kilometres of the Dutch or French border may also ask the neighbour's service. The boxes follow the same rule: they depend only on the grid cell the site lies in, and a service that is asked for more than one layer always gets boxes around the same cell.

6. **Other services you use yourself.**

   - **Life cycle assessment** downloads the KBOB data set from `www.lcadata.ch` when the panel needs it. Materials are matched in your browser, and nothing about the model is sent. The `privacy.third-party` feature does not turn this off.
   - **Upload to Cesium ion** sends the IFC model with your pending edits and all its properties to your own Cesium ion account (`api.cesium.com` and the upload address it returns). This happens only when you choose **Upload**.
   - The anniversary film on the start screen comes from Vercel Blob when you play it. The `privacy.third-party` feature hides it.
   - The viewer's MCP pages (`/mcp`) load their fonts from Google Fonts. The `privacy.third-party` feature does not turn this off.
   - A BCF server or another source you connect receives your sign-in and the requests you make there. See [BCF](bcf.md) and [Cloud storage](cloud-sources.md).

7. **IFCRender in the Render panel.** Preparing a shot and importing a result happen locally. Copy actions place the selected image or brief on your system clipboard. Pasting into the import area uses only the image you paste. **Open Gemini** opens a link without attaching anything. **Share images and brief** opens your device’s share sheet with the numbered images and prompt. Choose a destination only if you have permission to share those inputs. The viewer cannot control which apps appear or retrieve results from Gemini.

   If you choose **Gemini API**, confirm the inputs and click **Generate**, the browser sends the reviewed images and prompt directly to Google using your key. Images can include a selection guide, reference photo and previous result. The prompt can include material cues and lighting. Review visible text, dimensions and surroundings before sharing. The viewer does not attach the IFC file, camera metadata, model identifiers or coordinates. Use a restricted key on a trusted deployment. The key stays in memory across model changes and closing Render. Remove it under **Settings → API keys → Gemini**, reload or leave the page to clear it. Review [Google’s processing terms](https://ai.google.dev/gemini-api/terms) before sharing project information.

   Unsaved results last until reload. Saved images, source views, camera data, selection guides, prompts and version history stay in this site's IndexedDB. Reference photos are excluded from storage. Delete saved versions in **Results**. Downloads remain on your device.

## What you can do

| Goal | How |
|------|-----|
| Audit what's stored | Settings → Privacy → **Export JSON** on the action log; Extensions → Audit → **Export** on the audit log |
| Free the space of stored models | Settings → Privacy → **Clear stored models** |
| Wipe pattern suggestions | Settings → Privacy → **Clear** the action log |
| Stop the assistant from "remembering" preferences | Settings → Privacy → clear the textarea + Save overlay |
| Stop analytics (PostHog and Vercel) | Settings → Privacy → **Opt out of product analytics**. This also stops the Vercel page-view analytics |
| Stop the miner entirely | There is no switch for this. **Clear** removes the log's history, but new actions are logged again from then on |
| Forget an extension | Extensions tab → trash icon — removes bundle bytes, install record, granted capabilities |
| Forget a profile (flavor) | **Profiles** dialog → delete on the row (the active profile can't be deleted; switch first) |
| Reset to the baseline | **Profiles** dialog → **Reset** makes the empty baseline profile active, with no extensions. Other profiles are kept |
| Start clean for one session | Append `?safe=1` to the URL (see [Safe mode](extensions.md#safe-mode)) |

## First-launch disclosure

On the first launch where the extensions subsystem comes up, a one-time toast surfaces the headline:

> IFClite stores an action log on your device. The hosted viewer also sends anonymous product analytics unless you opt out in Privacy settings.

The toast has a **Privacy settings** action that opens the opt-out switch and local-data controls. The acknowledgement is persisted in localStorage so you only see it once per browser. Unless the host has switched the notice off (`privacy.notice`), analytics start only once it has been shown. To re-show it, clear the `ifclite.extensions.privacy-disclosure.v2` key.

## Source-of-truth references

- The no-content rule: [RFC §06 §7](../architecture/ai-customization/06-self-improvement.md)
- Action log schema: `packages/extensions/src/log/types.ts`
- Memory extractor: `packages/extensions/src/flavor/memory-extractor.ts`
- Audit log: `packages/extensions/src/audit/log.ts`
- Capability gating: `packages/extensions/src/host/check.ts`

### Saved reports and documents

Validation reports, comparison reports, and documents stay in the browser’s `ifc-lite-user-content` IndexedDB database. Library backup and recovery downloads are local exports; no account or upload is required. Migrated originals are retained for recovery, including content that cannot be parsed. Storage controls report failures and let you export unsaved drafts. Protecting browser storage requests permission from the browser; it does not send report content to a server. See [Storage, backup, and migration](documents.md#storage-backup-and-migration).


## Next steps

- [Extensions](extensions.md) — install, run, audit
- [Flavors](flavors.md) — what's in a flavor (and what isn't — the action log doesn't travel)
