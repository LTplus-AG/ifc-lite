# BCF Collaboration

IFClite supports **BCF (BIM Collaboration Format)**, the buildingSMART standard for topic tracking in BIM projects. The `@ifc-lite/bcf` package implements BCF 2.1 and 3.0 specifications.

Browser exports use the `.bcf` extension for BCF 2.1/3.0 interoperability. Solibri selects its importer by filename: the same 2.1 archive named `.bcfzip` can silently import zero topics. For an existing archive, rename the file to `.bcf`; do not unpack or rewrite it. IFClite reads both extensions. See [Solibri’s documented extension contract](https://solibri.github.io/Developer-Platform/latest/superrun-actions.html#export_bcf).

## What is BCF?

BCF allows teams to create, share, and manage **topics** linked to specific locations and components in a BIM model. Each topic can optionally be typed (Issue, Request, Comment, and more) and can include:

- **Viewpoints** - Camera positions and component visibility snapshots
- **Comments** - Discussion threads on the topic
- **Component references** - Links to specific IFC entities via GlobalId

## Quick Start

The viewer’s topic list identifies its current BCF workspace and reports the
number of topics in that workspace separately from those shown by the status
filter. An empty filtered view preserves the existing topics. Archive exports
include the whole workspace, including topics hidden by the filter. Topic
records and statuses do not establish that model checks, imports or server
topic retrieval are complete; the coverage indicator leaves that outcome
unknown. Loaded IFC models are not automatically claimed as topic source scope.

### Recovering an open project

The viewer autosaves the open BCF project in IndexedDB for this browser profile
and site. It restores the project at startup, including topics, comments,
viewpoints, snapshots and component references. Load the related IFC models
again to use those viewpoints in the viewport.

Autosave runs after a short pause in editing. Check the Issues panel for the
save status before you leave. Each working copy has a 32 MiB limit including
encoded images. The panel reports size limits, full browser storage and other
save failures. The last successful copy is retained when a save fails. Export
a BCF archive to keep the current edits, or remove snapshot viewpoints to
bring the project within the limit.

**Close BCF project** in the Issues panel menu clears the recovery copy. If storage refuses the clear, the project stays open so
you can export it or try closing it again. Closing the panel keeps the project
open. Importing a `.bcf` or `.bcfzip` replaces the
working project. **Download library backup** includes the open BCF project
within the same size limit. A library backup can restore its BCF project when
the Issues panel has no open project. Export and close your current project before
restoring a different one.

### Reading BCF Files

```typescript
import { readBCF } from '@ifc-lite/bcf';

// Read a .bcf or .bcfzip file
const project = await readBCF(bcfBuffer);

console.log(`Project: ${project.name}`);
console.log(`Topics: ${project.topics.size}`);

for (const [guid, topic] of project.topics) {
  console.log(`  ${topic.title} [${topic.topicStatus}]`);
  console.log(`    Comments: ${topic.comments.length}`);
  console.log(`    Viewpoints: ${topic.viewpoints.length}`);
}
```

If a topic or viewpoint cannot be read, the reader keeps the other items and
reports the skipped item through `onWarning`. The callback also reports an
unsupported version that was read using BCF 2.1 rules:

```typescript
import { readBCF } from '@ifc-lite/bcf';

const project = await readBCF(bcfBuffer, {
  onWarning: (message, kind) => console.warn(`BCF import ${kind}: ${message}`),
});
```

A warning still gives you a project to inspect. A rejected promise means the
archive could not be opened. For a missing `bcf.version`, request a fresh BCF
export. For a resource limit, ask for smaller archives or fewer snapshots.
The default limits are 250 MiB of input, 20,000 ZIP entries and 1 GiB expanded.
Keep the original archive if the reader reports skipped items.

### Creating BCF Projects

```typescript
import {
  createBCFProject,
  createBCFTopic,
  createBCFComment,
  addTopicToProject,
  addCommentToTopic,
  readBCF,
  writeBCF,
} from '@ifc-lite/bcf';

// Create a new project
const project = createBCFProject({ name: 'My BIM Review', version: '2.1' });

// Create a topic (issue)
const topic = createBCFTopic({
  title: 'Missing fire rating on wall W-042',
  description: 'Wall W-042 in corridor B3 requires 2-hour fire rating',
  author: 'reviewer@example.com',
  topicType: 'Issue',
  topicStatus: 'Open',
  priority: 'High',
  labels: ['fire-safety', 'corridor-B3'],
});

// Add a comment
const comment = createBCFComment({
  author: 'reviewer@example.com',
  comment: 'Please update the fire rating property in the model.',
});
addCommentToTopic(topic, comment);

// Add to project
addTopicToProject(project, topic);

// Export a BCF ZIP archive (returns a Blob; use .bcf as the filename)
const bcfBlob = await writeBCF(project);

// Check the archive itself before handing it off.
const reopened = await readBCF(bcfBlob);
const saved = reopened.topics.get(topic.guid);
if (!saved || saved.comments[0]?.comment !== comment.comment) {
  throw new Error('The exported topic or its comment is missing');
}
console.log(reopened.topics.size, saved.title);
```

Expect one topic titled **Missing fire rating on wall W-042**. Use its GUID
to look it up even when several topics share a title.

`createBCFTopic`, `createBCFComment` and `updateTopicStatus` record the author `ifc-lite` when given a blank one (`''` or whitespace only), because a blank author names nobody. `namesAuthor(author)` is the same check, for callers that want to refuse a blank author or pick their own default. Reading an archive is not affected: a file's own author is kept as written.

## Viewpoints

Viewpoints capture the camera state and component visibility at the time a topic is created. IFClite provides utilities to convert between viewer camera state and BCF viewpoint format.

### Creating Viewpoints

```typescript
import { createViewpoint } from '@ifc-lite/bcf';

// Example bounds in the same viewer frame as the camera.
const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 10, z: 30 } };
const viewpoint = createViewpoint({
  camera: currentCameraState,
  bounds,
  selectedGuids, // IFC GlobalIds
  hiddenGuids,
  sectionPlanes: [
    { axis: 'down', position: 40, enabled: true, flipped: false },
    { axis: 'side', position: 70, enabled: true, flipped: true },
  ],
});
console.log(viewpoint.clippingPlanes?.length); // 2
```

Use your model’s actual bounds for capture and restore. Without `bounds`,
capture omits the cuts. Only enabled planes are included, and `sectionPlanes`
takes precedence over the single `sectionPlane` option. You can also pass a
base64 screenshot as `snapshot`.

For isolation, supply `visibleGuids` instead of `hiddenGuids`. An empty
`visibleGuids` array hides everything. If a restored view looks empty, check
for that case first. Omit `visibleGuids` to turn isolation off.

Creating a viewpoint leaves the topic unchanged. Import `addViewpointToTopic`
from `@ifc-lite/bcf` and call `addViewpointToTopic(topic, viewpoint)` before
`writeBCF(project)`. For a shifted model, attach the world-space viewpoint
from [Coordinate frames](#coordinate-frames) instead.

`aspectRatio` is the viewport's width divided by its height, and it is
**required for BCF 3.0**. `v3_0/visinfo.xsd` makes `<AspectRatio>` a mandatory
child of both camera types, and `@ifc-lite/bcf` will not invent one, so
`writeBCF` throws for the whole archive on the first camera that lacks it. It
must be finite and greater than zero. BCF 2.1 has no such element, so leave it
unset when writing 2.1 rather than assert a viewport nobody had.

Note that a project's version is not always chosen in your own code:
`readBCF` sets `project.version` from the imported `bcf.version`, so importing
another tool's 3.0 archive and adding a viewpoint lands on the 3.0 rule.

### Restoring Viewpoints

```typescript
import { extractViewpointState } from '@ifc-lite/bcf';

// Convert BCF viewpoint back to viewer state
const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 10, z: 30 } };
const state = extractViewpointState(viewpoint, bounds);
console.log(state.sectionPlanes?.map(p => p.position)); // [40, 70] for the example
// state.camera - { position, target, up, fov, isOrthographic?, orthoScale? }
// state.sectionPlane - the first clipping plane (for a single-plane viewer)
// state.sectionPlanes - every clipping plane, in order
// state.selectedGuids - entities to highlight
// state.hiddenGuids - entities to hide
// state.visibleGuids - entities for isolation mode (null when isolation is off; [] when isolation is on but matched nothing)
// state.coloredGuids - entities with color overrides
```

If the camera returns but the cuts do not, check `viewpoint.clippingPlanes`.
When planes are present, pass the bounds to `extractViewpointState` so it
can convert their locations back to percentages.

In the viewer, opening a viewpoint restores its projection mode, camera up
vector, and perspective field of view or orthographic view-to-world scale along
with its position and viewing direction. A viewpoint stores a direction rather
than a target distance, so the viewer keeps its current orbit distance when it
rebuilds the target. The camera's aspect ratio still follows the viewport.

A clipping plane comes back as a `position` percentage of the bounds you pass
along its dominant axis, and it is not clamped: a location outside the bounds
gives a position below 0 or above 100, so a cut above the model's top (a plan
cut through the top storey, for example) stays where the viewpoint put it. A
non-finite location gives 50, the midpoint. Clamp it yourself if your viewer's
section control only accepts 0-100.

### Coordinate frames

BCF positions (`CameraViewPoint`, clipping-plane and bitmap locations, line
points) are IFC **world** coordinates, Z-up. IFClite's geometry is not: for a
georeferenced or otherwise far-from-origin model the mesher subtracts an RTC
offset and possibly an origin shift, so a renderer camera, a section plane and
every mesh or clash bound are in that shifted render frame, Y-up. Writing a
render-frame camera puts it kilometres from the building in BIMcollab, usBIM
or Solibri.

`@ifc-lite/geometry/world-frame` owns the conversion. `renderFrameWorldOffset` turns a
`GeometryResult`'s `coordinateInfo` into the render frame -> world translation
in BCF axes; `translateViewpoint` applies it on export, and
`viewpointFromWorld` undoes it on import (a viewpoint written by ifc-lite
before #4806, still in the render frame, is recognised against the model
bounds and kept as it is). For a federation, `federationFrameInfo` picks the
federation's shared RTC frame (see [Federation → Coordinates in a
Federation](federation.md#coordinates-in-a-federation)), which every supported
meshed model is converged onto whatever order the models loaded in.

```typescript
import { createViewpoint, translateViewpoint, viewpointFromWorld } from '@ifc-lite/bcf';
import { renderFrameWorldOffset } from '@ifc-lite/geometry/world-frame';

const offset = renderFrameWorldOffset(result.coordinateInfo);

// Export: render-frame camera -> world viewpoint
const worldViewpoint = translateViewpoint(createViewpoint({ camera: currentCameraState }), offset);

// Import: world viewpoint -> render frame, before extractViewpointState
const localViewpoint = viewpointFromWorld(worldViewpoint, offset, result.coordinateInfo.shiftedBounds);
```

The viewer, `ifc-lite clash --bcf`, the MCP playground's `clash_bcf_export`
and `bim.bcf` in the SDK all do this for you. In the SDK,
`bim.bcf.createViewpoint({ camera: bim.viewer.getCamera() })` writes world
coordinates and `bim.bcf.extractViewpointState()` returns a camera for
`bim.viewer.setCamera()` whenever the host's viewer backend implements the
optional `getRenderFrameOffset()` (the ifc-lite viewer does); without it no
offset is applied. The low-level converters (`cameraToPerspective`,
`sectionPlaneToClippingPlane`, ...) never change frames.

## GUID Conversion

BCF uses UUID format while IFC uses a compressed 22-character GlobalId (base64). The package re-exports conversion utilities (from `@ifc-lite/encoding`):

```typescript
import { uuidToIfcGuid, ifcGuidToUuid, isValidIfcGuid } from '@ifc-lite/bcf';

const ifcGuid = uuidToIfcGuid('a1b2c3d4-e5f6-7890-abcd-ef1234567890');
const uuid = ifcGuidToUuid('0YvctA6Hn0pgmBdv0cPwH6');

if (isValidIfcGuid(guid)) {
  // Valid 22-character IFC GlobalId
}
```

`generateIfcGuid`, `generateUuid`, and `isValidUuid` are also re-exported.

In the viewer, a viewpoint carries every cutting plane (one clipping plane each), and activating one shows them all, replacing the planes on screen, or clears the cut when it has none. BCF has no slot for a plane's name, so planes come back as A, B, C; more than eight planes show the first eight. Closing the Issues panel gives back the section cuts and tool you had before the first viewpoint, unless you changed them in the meantime.

## IDS Validation Reports as BCF

Failed IDS validation results can be turned into a BCF project, one topic per failure group:

```typescript
import { createBCFFromIDSReport, writeBCF } from '@ifc-lite/bcf';

const project = createBCFFromIDSReport(reportInput, options);
const blob = await writeBCF(project);
```

The viewer's Data validation panel (IDS validation entry) uses this to export validation failures as BCF, with optional camera viewpoints and snapshots. See [IDS Validation](ids.md).

`createBCFFromIDSReport` stops at `maxTopics` (default 1,000) and adds one Info topic saying how many items were left out. The viewer's export dialog defaults to one topic per failing specification, because one topic per entity grows with the model. It also shows how many topics the chosen grouping makes and warns before an export would pass the cap. Every exported viewpoint carries a snapshot, because BIMcollab Zoom and other BCF tools treat a viewpoint without one as missing ("This issue has no viewpoint to zoom to"). Grouped specification topics are always captured, once per topic, using that topic's camera; if the 3D view is unavailable or a capture fails, they get the placeholder instead of failing the export. Per-entity and per-requirement topics are captured when snapshots are enabled; otherwise, and in headless `createBCFFromIDSReport` exports, they get a plain placeholder image. `fillMissingSnapshots(project)` applies the same placeholder to any other project.

The viewer frames assemblies using their geometry-bearing descendants and includes those descendants in the BCF visibility and coloring. If complete bounds are unavailable, enabling cameras preserves the current viewer camera and records that limitation in the topic description. A failure with no renderable geometry retains visible model context. Spatial containers without direct geometry also retain model context in the viewpoint and snapshot, because aggregate descendants alone do not include their spatially contained elements. Requested cameras or snapshots that cannot be obtained produce an export error instead of a silently incomplete download.

Exporting `version: '3.0'` also needs `entityBounds`. BCF 3.0 requires exactly one camera per viewpoint, and `createBCFFromIDSReport` computes that camera only from the bounds you pass, keyed `"modelId:expressId"`. Bounds that are absent, or that cover only some of the entities a viewpoint frames, make the call throw and name the topic it could not frame, rather than write a partial view that leaves the rest off screen. With no bounds to hand, export `version: '2.1'`, or set an explicit camera on every viewpoint before writing 3.0.

A computed camera gets an `AspectRatio` of 16/9, the convention for a viewpoint that never had a viewport behind it. Pass `aspectRatio` to use your own viewport's width / height instead; it must be a finite number greater than 0, since `visinfo.xsd` types `AspectRatio` as `PositiveDouble`, and the option is rejected where you set it rather than later inside `writeBCF`.

## Clash Results as BCF

The clash package (`@ifc-lite/clash/bcf`) exports clash detection results as a BCF 2.1 project, one topic per clash group:

```typescript
import { createBCFFromClashResult, mapBcfToClashes } from '@ifc-lite/clash/bcf';
import { clashReviewKey } from '@ifc-lite/clash';
import { renderFrameWorldOffset } from '@ifc-lite/geometry/world-frame';

const project = await createBCFFromClashResult(clashResult, groups, {
  author: 'clash@ifc-lite',
  projectName: 'Clash report',
  // Optional: map each clash to its review status ('open' | 'resolved' | 'accepted')
  reviewStatusOf: (clash) => myReviews.get(clashReviewKey(clash))?.status ?? 'open',
  // Clash bounds are in the mesher's render frame; BCF cameras must be world.
  worldOffset: renderFrameWorldOffset(result.coordinateInfo),
});
```

`clashReviewKey` (from `@ifc-lite/clash`) builds a durable, model-independent key from the rule id and the two element GUIDs, so a review re-attaches to the same clash after a re-run or model revision.

Clash review status (`open` / `resolved` / `accepted`, tracked with an optional comment in the viewer's clash panel) flows into the export: each topic's status is the least-resolved status among its member clashes, mapped to a BCF `TopicStatus` for maximum interoperability (`open` -> `Open`, `resolved` and `accepted` -> `Closed`). The finer open/resolved/accepted breakdown is preserved in the topic description. Topic GUIDs are deterministic per clash group, so topic identity is stable across re-exports, and `mapBcfToClashes` reads a BCF project back into a clash-id -> topic/status map for round-tripping.

## 3D Overlay Markers

For rendering BCF topics as markers in a 3D view, the package provides viewer-agnostic marker positioning. `computeMarkerPositions` turns topics into world-space (Y-up) markers — a pin position, an optional connector anchor on the referenced component, and the topic's title, status and priority — and leaves drawing them to your renderer:

```typescript
import { computeMarkerPositions, type BCFTopic, type OverlayBBox } from '@ifc-lite/bcf';

declare const topics: BCFTopic[];
declare function boundsForGuid(ifcGuid: string): OverlayBBox | null;

const markers = computeMarkerPositions(topics, boundsForGuid, {
  statusFilter: ['Open', 'In Progress'],
});
for (const marker of markers) {
  // Project marker.position (and marker.connectorAnchor, when present) to
  // screen space with your own camera, then draw a pin coloured by marker.status.
}
```

The package no longer ships a DOM renderer for these markers. The IFClite viewer draws them as `Pin` / `AnchoredCard` primitives on its shared scene-overlay projector; any other host renders them from `computeMarkerPositions`' output.

## BCF Servers (BCF API)

Beyond BCF archive files, the `@ifc-lite/bcf-api` package connects to [buildingSMART BCF API](https://github.com/buildingSMART/BCF-API) (OpenCDE) servers and pulls their topics into the same `BCFProject` model:

```typescript
import {
  BcfApiClient,
  discoverBcfService,
  requestPasswordToken,
  fetchProjectAsBCF,
} from '@ifc-lite/bcf-api';

// Normalizes the address, negotiates the BCF API version (3.0, else 2.1) and
// fetches the server's `/auth` document. Vendors tell users to enter the bare
// space or instance URL (BIMcollab: https://myspace.bimcollab.com) while
// serving the API under a path, so a pathless address is also tried at
// `/bcf`; `baseUrl` is whichever answered.
const { baseUrl, version, authInfo } = await discoverBcfService({
  baseUrl: 'https://example.com/bcf',
});

// Then sign in with the OAuth2 password grant against the discovered endpoint
const token = await requestPasswordToken({
  tokenUrl: authInfo.oauth2_token_url!,
  username: 'you@example.com',
  password: 'secret',
});

const client = new BcfApiClient({ baseUrl, version, getAccessToken: () => token.access_token });
const projects = await client.getProjects();

// Topics, comments, viewpoints (cameras, selection, coloring, visibility)
// and snapshots, assembled into an @ifc-lite/bcf BCFProject
const { project, warnings } = await fetchProjectAsBCF(client, projects[0].project_id);
console.log(`Pulled ${project.topics.size} topics (${warnings.length} warnings)`);
```

The client speaks BCF API 3.0 and 2.1 (projects, extensions, topics with OData paging, comments, viewpoints, component subresources, snapshots) with the same method signatures on both; on 3.0 `/auth` and `/current-user` come from the Foundation API. See the package README for what differs. Non-authentication per-item failures — a missing snapshot, an unreadable components resource — degrade to `warnings` entries; authentication failures (401) and an unreachable topics collection reject the whole pull.

### Request controls and write mapping

Every client method takes an optional trailing `BcfRequestOptions` (`signal`, `timeoutMs`, `headers`), and `topicToApiWrite` / `viewpointToApi` turn `@ifc-lite/bcf` topics and viewpoints into request bodies:

```typescript
import { BcfApiClient, BcfApiError, topicToApiWrite } from '@ifc-lite/bcf-api';
import { createBCFTopic } from '@ifc-lite/bcf';

const writer = new BcfApiClient({ baseUrl: 'https://example.com/bcf', getAccessToken: () => 'token' });
const draft = createBCFTopic({ title: 'Duct crosses beam', author: 'you@example.com', topicType: 'Clash' });
try {
  const created = await writer.createTopic('project-id', topicToApiWrite(draft), { timeoutMs: 30_000 });
  console.log(`Created ${created.guid}`);
} catch (error) {
  if (error instanceof BcfApiError) console.error(`Refused with HTTP ${error.status}; nothing was applied`);
  // A timeout, abort or dropped connection is NOT "not sent": the server may
  // have created the topic. Look it up before sending the write again.
  else console.error('Outcome unknown; check the project before retrying', error);
}
```

A BCF create is not idempotent and the write bodies carry no client correlation id, so a request that fails after it left the browser has an unknown outcome. An already-aborted signal is refused before `fetch` is called. `viewpointToApi` always writes `default_visibility`, because BCF API defaults it to `false` (isolation) while BCF-XML defaults it to `true`.

## Viewer Integration

In the IFClite viewer, BCF is integrated through the **Issues** panel. The viewer calls a BCF topic an *issue*:

1. **Load BCF** - Open the Issues panel and use its Import button to pick a `.bcf` or `.bcfzip` file (dropping one onto the main viewport is not supported — it names a model file, not a BCF archive). Load the IFC model a BCF's topics were captured from *before* importing it, so their viewpoints and component references resolve; the panel warns when you import with no model loaded.
2. **Connect to a BCF server** - The cloud button in the panel header connects to a BCF API server — pick a known server (Aconex regions, BIMcollab, BIMData.io, BIM Track/Newforma Konekt, buildagil, Catenda Hub, Dalux Field, OpenProject, StreamBIM) or enter a custom URL, sign in via the browser OAuth popup (authorization code + PKCE, with dynamic client registration where the server offers it), email & password, a pasted access token, or OAuth client credentials — then list its projects and load topics, viewpoints, and snapshots straight into the panel
   - **Vendor-issued OAuth apps.** Some vendors — BIMcollab in particular — issue OAuth client ids to *application* developers, never to the people who administer a space, and refuse the password and client-credentials grants for such a client. Space users therefore cannot supply a client id themselves. A deployment signs its users in through its own registered client instead:

     ```
     VITE_BCF_APP_BIMCOLLAB_CLIENT_ID=<issued client id>
     VITE_BCF_APP_BIMCOLLAB_REDIRECT_URI=<only if the vendor registered something other than https://<this origin>/oauth/bcf/callback>
     ```

     The same pair works for every preset: `VITE_BCF_APP_<PRESET>_CLIENT_ID` and `VITE_BCF_APP_<PRESET>_REDIRECT_URI`, where `<PRESET>` is the preset id upper-cased with `-` as `_` (for example `VITE_BCF_APP_ACONEX_EUROPE_CLIENT_ID`). buildagil instead reuses `VITE_BUILDAGIL_CLIENT_ID`, the client of the [buildagil cloud source](cloud-sources.md).

     With the app configured, picking that server shows no client-id field: the user enters their space URL, clicks Connect and signs in with their own account in the popup. Only the public client id and redirect URI may use `VITE_*`; never put a client secret there because Vite exposes those values to browser code. PKCE and the registered redirect URI protect the authorization code. A public client exchanges the code in the browser; a confidential one goes through the token relay below. The redirect URI must be on the deployment's own origin, because the popup hands the result back over an origin-scoped `BroadcastChannel`. Without the app, the form says plainly that the vendor issues client ids to application vendors instead of asking the user to register one. To develop against BIMcollab's playground, whose published client is pinned to `http://localhost:5000/Callback`, set that as the redirect URI and run `vite --port 5000`; the dev server routes the configured path to the callback page.
   - **Confidential vendor clients (BIMcollab).** IFClite's production BIMcollab client (`4e5649c2-6ea1-4736-8abc-8a91bbefcde3`, registered callbacks `https://www.ifclite.com/oauth/bcf/callback` and `http://localhost:5000/oauth/bcf/callback`) is a *confidential* client: the space's token endpoint answers a code exchange or a refresh without the client secret with `invalid_client`. The secret can't be in the browser, so the deployment runs a same-origin token relay at `/api/bcf/oauth/token` (`api/bcf/oauth/token.ts`, handler in `server/bcf/oauth-token-relay.ts`). The popup still does the authorization request with PKCE. The code exchange, and every later refresh of that session, go to the relay, which adds the client id and secret from server-only env and posts to the space's token endpoint. The browser stores no secret. The session records that it was relayed, so refreshes take the same route.

     The relay accepts exactly two grants (`authorization_code` with `tokenUrl`, `code`, `redirectUri`, `codeVerifier`; `refresh_token` with `tokenUrl`, `refreshToken`) as same-origin `application/json` POSTs from an allowlisted `Origin`. `tokenUrl` must be `https://<space>.bimcollab.com/identity/connect/token` (one DNS label, no userinfo, port or query), and `redirectUri` must be on the server's allowlist. It caps the request body, never follows redirects, times out the upstream call, answers with `Cache-Control: no-store`, and cuts vendor errors down to `error` / `error_description`. A caller who already holds a refresh token, or a code and its verifier, can still redeem it through the relay, because that is the service it provides. Put a Vercel WAF rate-limit rule on `/api/bcf/oauth/token`.

     Environment, set on the Vercel project. Both kinds take effect on the next deployment:

     | Variable | Kind | Value |
     |---|---|---|
     | `VITE_BCF_APP_BIMCOLLAB_CLIENT_ID` | public, compiled into the bundle | the client id |
     | `VITE_BCF_APP_BIMCOLLAB_TOKEN_RELAY` | public, compiled into the bundle | `/api/bcf/oauth/token` |
     | `BCF_BIMCOLLAB_CLIENT_ID` | server-only | the same client id |
     | `BCF_BIMCOLLAB_CLIENT_SECRET` | server-only, mark *Sensitive* | the client secret |
     | `BCF_BIMCOLLAB_REDIRECT_URIS` | server-only, optional | comma-separated; defaults to the two registered callbacks |
     | `BCF_TOKEN_RELAY_ALLOWED_ORIGINS` | server-only, optional | comma-separated; defaults to the redirect URIs' origins |

     Never give the secret a `VITE_` prefix. Only `VITE_*` values reach browser code, and the bundle test fails if a secret does. If the server-only pair is missing, the relay answers `503 relay_not_configured` before contacting BIMcollab, and the viewer falls back to the direct, public-client exchange. For this confidential client that fallback ends in `invalid_client`, so set both halves.

     To test locally against the production client, put all four values in `apps/viewer/.env.local` (gitignored) or your shell env:

     ```
     VITE_BCF_APP_BIMCOLLAB_CLIENT_ID=4e5649c2-6ea1-4736-8abc-8a91bbefcde3
     VITE_BCF_APP_BIMCOLLAB_TOKEN_RELAY=/api/bcf/oauth/token
     BCF_BIMCOLLAB_CLIENT_ID=4e5649c2-6ea1-4736-8abc-8a91bbefcde3
     BCF_BIMCOLLAB_CLIENT_SECRET=<the secret; never commit it>
     ```

     Then build once (`pnpm build`) and run `pnpm exec vite --port 5000 --strictPort` in `apps/viewer`. Open `http://localhost:5000`, not `127.0.0.1`: the registered callback and the relay's origin allowlist both name `localhost`. The dev server serves `/api/bcf/oauth/token` with the same handler as production and reads the `BCF_*` values in the Node process. Vite exposes only `VITE_*` to the browser.
3. **Browse Topics** - View all issues with status, priority, and labels. A topic's issue number (`#42`) stands before its title, so issues with the same name can be told apart. BIMcollab sends it as the topic `index`; a BCF API 3.0 server that sends only a `server_assigned_id` shows that id instead. Search by number (`42` or `#42`), title or description. The server assigns the number: a topic you create locally has none, and takes the server's as soon as **Create on BIMcollab** is confirmed.
4. **Navigate Viewpoints** - Click a viewpoint to restore camera and visibility
5. **Add Comments** - Discuss issues directly in the viewer
6. **Create Topics** - Select entities, position camera, and create new issues
7. **Export BCF** - Save the project as a `.bcf` file for sharing. Activity records archive writing and browser publication, including failure details. Closing the panel leaves the native export running; this writer does not support Cancel.

### Publish all changes to BIMcollab

After **Load topics**, each topic in the list and in its details shows whether your changes are on BIMcollab. Every mark has its own icon, and its meaning appears when you point at it:

| Mark | Meaning |
|---|---|
| Red, **Changes not published** | You created or edited the topic, or added a comment, and the server has not confirmed it. A refused, conflicting or unanswered write stays red. |
| Green, **Changes published** | The server confirmed your changes since the last **Load topics**, and you have not edited the topic again. |
| Gray, **No changes to publish** | You have not changed anything that can be published since the last **Load topics**. |

A change that cannot be sent keeps the topic red. Viewpoints and deletions stay local and do not change the mark. A colleague's later edit on the server does not either: the mark describes your changes, not the current server version. A project opened from a file has no marks.

**Publish all changes** sends every red topic, one after another, including topics hidden by the search or the status filter. Each one goes through the checks described below. Afterwards the panel shows how many topics were published, refused, need a decision or were not sent. A refused topic or a conflict does not hold up the others. If the server gives no clear answer, the account changes or the browser cannot save the publication, the remaining topics are not sent. A topic you edit while publishing runs is left for the next time. You can open topics meanwhile. If you close the panel, the request under way finishes and no further topic is sent.

### Send a topic to BIMcollab

1. Open **BCF Server**, sign in to your BIMcollab space, choose a project and select **Load topics**. Export any local work you want to keep before replacing it. A file import or restored autosave has no live destination, even if its project ID matches.
2. Create a topic or open one and choose **Edit topic**. To close an issue, select the closing status offered by the project, such as **Closed**. Saving edits or selecting a status changes your local copy.
3. Check the project, space and account in the topic details. Select **Create on BIMcollab** or **Publish changes to BIMcollab**. This sends the selected topic's fields and the comments you added since loading the project. If a comment refers to a viewpoint you captured locally, the viewpoint is sent first and linked. Other local viewpoints, attachments, deletions and edits to comments already sent stay local.
4. Look for **Confirmed** and the server ID under **Last publication**. Each comment and viewpoint has its own line, so you can see what was sent if part of the publication fails. Publishing again sends only what is not confirmed yet. Subsequent changes use that ID. IFClite checks the latest topic before updating and retains extra fields from that response because [BIMcollab replaces the issue on PUT](https://helpcenter.bimcollab.com/en/articles/870666-connection-api-behavior-compared-to-the-bcf-api-standard).

If a project rejects a value, edit it using the [project's allowed values](https://helpcenter.bimcollab.com/en/articles/870646-getting-started-with-the-connection-api). If access is denied, check the signed-in account and ask the project administrator about create, update or status permissions. Then publish again. If a colleague has changed the topic, check their version before deciding whether to overwrite it. **Overwrite with my update** authorizes the next publish of the same edits. The panel applies only the fields you changed or cleared to the latest server topic. To take their version, keep it on the server and reload the project after saving any other local work.

If the result is unknown, use **Check server** before trying again. Verify the issue number, ID, author and date before choosing **This is ours** for a possible match. A title or comment text alone cannot identify a write. Later comments wait until you decide, so they stay in order. If you compared every match and none is yours, choose **None of these is ours**. IFClite checks the server once more, then closes the pending write without sending anything. If the server may hold more matches than the list shows, the write stays open instead. After it is closed, publish again from the topic details if you still want the topic there. If there is no trace, choose **Clear pending write (no trace found)** and then publish again from the topic details. After a reload, check and clear pending decisions in **BCF drafts & publication**. For a missing create, keep the restored local project open and save other local work first. Load the same project with the same account in **BCF Server**. The panel keeps the cleared local topic if its GUID is absent from the server. Open its details and select **Create on BIMcollab** to send it. Loading alone sends nothing.

## BCF drafts and publication

The viewer drafts BCF topics from reviewed clash work and publishes them through a durable outbox (#6896). Open it with the checklist button in the Issues panel header.

- **Draft.** In the Clash panel's *Groups* view, **Draft issues from N groups** turns every group of the active grouping workspace into one draft topic holding exactly that group's findings in the current run. **Draft BCF (n)** beside the export actions drafts one topic from the checked clashes. Each topic stores its findings' durable identities (review key and occurrence key), a viewpoint framed by the same clash BCF bridge as the archive export (A/B colours, world coordinates), the type `Clash`, status `Open`, a priority from the worst severity, and no assignee. Drafts are saved in the browser's user-content library, with the same backup, import and recovery as other libraries.
- **Review.** Rename and edit fields, remove a finding, split chosen findings into a new topic, merge topics (the first keeps its GUID), and add comments. A finding can belong to only one topic; an edit that would break that is refused. The assignee list is filled only from the selected server project's `user_id_type` after **Check project**.
- **Reconcile.** **Compare** matches every member against the current clash run (occurrence first, then the model-independent review key) and lists, per topic, the findings that are unchanged, gone, newly matched by the source group, or held by another topic. Nothing changes until **Apply** is pressed for that topic; a finding held by another topic is never moved, and new matches of a group that backs several split topics are left for you to place.
- **Archive.** **Export .bcf** records running, completed or failed archive publication in Activity, with failures also shown in a toast. The native writer continues after the dialog closes and has no Cancel. It writes plain BCF 2.1: other tools see normal topics, comments and viewpoints. Each description ends with a generated mapping footer (batch, topic, member digest and member identities) that **Import BCF archive** reads back into the same batch, topic GUIDs and members. Plain archives import as unmapped topics; a footer whose member lines no longer match its digest is reported and ignored.
- **Publish.** Pick a project of the connected server. **Check project** compares the writes with the project's `project_actions` and extension vocabularies (type, status, priority, stage, labels, users) and refuses with nothing sent when a value or permission is not allowed. **Publish** records every effect (create topic, viewpoint, comment, update) as an outbox entry before sending it, then stores the server's receipt. Republishing the same batch never creates a topic twice: topics already created get an update only when their fields changed, and an update is held back when someone edited the server topic since it was published (**Overwrite with my update** or **Keep the server version**).
- **Unknown outcomes.** If the connection drops after a write was sent, the entry becomes *Unknown outcome*. It is never sent again automatically, and neither is anything depending on it. **Check server** looks for it — a created topic by its footer, a comment by its trailer, a viewpoint by its GUID — and records a found match as published. Several candidates are listed for you to choose; only when the server shows no trace can it be sent again. A write interrupted by closing the page is treated the same way after reload; queued writes resume when you publish again.
- **Backups.** Outbox records imported from a library backup arrive blocked: they keep their published receipts but nothing is sent until each open entry is checked against the server.

The connected client refreshes the access token once when the server answers 401 and repeats that request; a 401 is a refusal before anything is applied, so the repeat cannot duplicate a write. Flow `bcf.createTopic` / `bcf.addComment` runs in the viewer use the same outbox (see [Flow](flow.md)).

### Write error redaction and receipts

Direct BCF create errors expose a safe failure class and valid HTTP status
instead of remote response bodies, detail URLs or causes. Local preflight
diagnostics and publication gateway refusal/recovery text are retained after
actual bearer redaction. An actual non-2xx redirect response remains uncertain
even when the HTTP client reports it as an API error; it never authorizes an
automatic retry.

BCF write receipts keep the validated primary `guid` and optional comment
`topic_guid`, `viewpoint_guid` and `reply_to_comment_guid` values and their
fixed protocol keys unchanged, including null optional relationships. If the
server returns an identifier containing the actual bearer, the write reports an
unknown outcome before owned receipt settlement or output; there is no
automatic retry. DTO data and dynamic keys remain redacted. A short bearer
matching part of the fixed protocol field name does not rename that key. The
browser journal validates closed intent/payload schemas and inspects known
credential values and dynamic keys; fixed names such as `topicGuid` are
protocol names. Unknown fields and credential values or syntax remain refused.

## Key Types

| Type | Description |
|------|-------------|
| `BCFProject` | Top-level container with topics map and version |
| `BCFTopic` | A topic with title, status, comments, and viewpoints |
| `BCFComment` | A comment on a topic with author and timestamp |
| `BCFViewpoint` | Camera state, component visibility, and clipping planes |
| `BCFComponents` | Selected, visible, and colored component references |
| `BCFClippingPlane` | Section plane definition (location + direction) |
