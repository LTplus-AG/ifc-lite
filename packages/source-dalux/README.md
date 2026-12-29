# @ifc-lite/source-dalux

Dalux Build (Box) file-source provider for ifc-lite.

Implements `FileSourceProvider` from `@ifc-lite/plugin-api` to browse projects,
file areas, folders, and files in Dalux Build, and download IFC revisions
directly into the viewer.

Has no runtime dependencies beyond `@ifc-lite/plugin-api`. Requests go through
the host-provided `fetch`, and responses are narrowed by hand-written decoders
in `src/dalux-types.ts` that reject wrong-typed fields rather than coercing
them, dropping an individually invalid row from a listing instead of failing
the whole page.

Targets the Dalux **API Identities** auth model (legacy API keys expired
2026-02-28). The default API base URL is `https://node1.field.dalux.com/service/api`.
Dalux assigns each customer a node and shows the base URL next to the API key;
users on another node paste it into the optional `baseUrl` preference. Only the
node name (`node2`, ...) is kept, and only for `nodeN.field.dalux.com` hosts;
any other URL is rejected. For a non-default node, relayed requests carry it
as a `daluxNode` query parameter, and the relay checks it against its own
node pattern before choosing the upstream host. Blank input or `node1` uses
the default and sends no parameter.

```bash
npm install @ifc-lite/source-dalux
```

```ts
import { DaluxBuildProvider } from '@ifc-lite/source-dalux';

const provider = new DaluxBuildProvider(); // apiKey and baseUrl are provider preferences
```

## Revision history

Dalux has no endpoint that lists a file's revisions directly. `listRevisions`
answers from **version sets** instead: a named, lockable snapshot that pins
one revision of every file in a file area. Sweeping a project's version sets
(`GET /2.1/projects/{p}/version_sets` then `GET /3.0/.../version_sets/{vs}/files`,
`src/commit-index.ts`) reconstructs each covered file's revision history —
which is also the only per-file history Dalux exposes at all, so the current revision is included even when no version set pins it. The sweep is cached per project for a few
minutes and shared across every call, so opening "Versions" on several files
costs it once.

Two sets pinning the same revision collapse into one entry (the model did not
change between them); ordering puts numbered revisions first (highest number first), then date,
sweep position and ID. `lastModified` is date-only, so same-day revisions
would otherwise tie.

The current file revision is always included, even if no version set pins it.
Dates stay blank when unavailable, and raw author IDs are not displayed as names.
The project history is cached for five minutes; rebuilding reads fresh pins.
A failed or undecodable set makes history unavailable with an explicit error and
short retry window. Projects above 250 version sets are refused rather than
silently showing an arbitrary older subset: the listing has no documented date
or recency order from which to choose the newest sets safely.

Revision history supports model files. Requests for document history report that it is unavailable rather than presenting a current-only list as complete.


## CORS

The Dalux API does not send CORS headers, so direct browser fetches to it
will fail. The viewer routes Dalux requests through a fixed same-origin path
(`/api/dalux/*`) served by `server/sources/dalux-relay.ts`, the same handler in
production (`api/dalux.ts`) and in Vite dev (`apps/viewer/vite-plugins/dalux-relay.ts`).
The user's own API key is attached client-side and never leaves the browser
except as part of the relayed request; there is no shared server-side secret.
`DALUX_RELAY_ALLOWED_ORIGINS` (comma-separated) sets the relay's origin
allowlist; it defaults to `APP_URL`.

The relay is read-only (GET/HEAD) on API versions `2.0`, `5.0`, `5.1` and
`6.1`, plus the two `1.1` file-property mapping reads. Its only write is the file upload
(`server/sources/dalux-relay-upload.ts`): POST on exactly the slot, part and
finalize paths, with the media type, `Content-Range` and `Content-Disposition`
each step requires. A relayed part is capped at 4 MiB (the function request-body
limit), below the 100 MiB Dalux itself accepts, so uploads through the relay
must use parts of at most `MAX_RELAYED_BODY_BYTES`.

## API key storage

The API key is stored in the browser's `localStorage`, unencrypted, with no
expiry. Anything that can execute script in the page (e.g. the viewer's own
script panel) can read it. Users who want to revoke access should rotate the
key in Dalux and use the "forget key" action in Source Settings.

### BIMcollab relay

The viewer also serves `/api/bimcollab/*` through the same production-handler
pattern in Vite and on Vercel. It accepts a caller's OAuth bearer for enumerated
Documents API reads (`docs/<spaceGuid>/…` in the EU region,
`docs/uk/<spaceGuid>/…` in the UK region), streaming web-app downloads
(`space/<label>/download/<id>`), and a fixed, paged index request
(`space/<label>/index?locationId=<id>&projectId=<id>`; project is optional).
Index results contain only document/version identifiers, names and attachment
metadata; an index over 5,000 records is an error (never truncated), and an
unreadable record marks the result `incomplete`. Cookies are never forwarded and responses
are not cached. `BIMCOLLAB_RELAY_ALLOWED_ORIGINS` overrides the comma-separated
origin allowlist; defaults include `APP_URL` and registered BIMcollab callback
origins. Configure a Vercel WAF rate-limit rule on `/api/bimcollab`: holders of
valid tokens can otherwise consume deployment bandwidth through our egress IPs.

## Saving back to Dalux

`uploadFile` writes bytes back through Dalux's upload API (official spec, "File upload"):
a slot (`POST /1.0/.../upload`), the bytes in parts with `Content-Range`, then `POST /2.0/.../upload/{guid}/finalize`. Nothing is
overwritten. Parts are 4 MiB (`DALUX_DEFAULT_PART_BYTES`): the same-origin relay
caps a relayed body there, below the function request-body limit, although
Dalux itself accepts parts up to 100 MiB (`DALUX_MAX_PART_BYTES`).

| Mode | Finalize body | Notes |
| --- | --- | --- |
| `new-version` | `fileId` | Keeps the file's name, type and existing properties. |
| `new-file` | `folderId` | In the container the caller chooses. |
| `new-location` | `folderId` | Same call; a separate mode because `shared` and `published` file areas refuse uploads. |

The provider checks for conflicts before the first upload POST. `stale-base`
reports a revision mismatch, and `name-exists` reports a case-insensitive name
match in the same folder. `destination-refused` covers shared or published file
areas, folders with required properties for new files, unverifiable base
revisions and invalid file names. It also covers saving a new file into a
file area's root. Adding a revision to a deleted file rejects with
`DaluxUploadError`. File areas are listed with
`acceptsUploads: false` until the root mapping is verified live (#11609).
Check-then-write is not atomic: Dalux has no
conditional write, so a concurrent writer can still win the gap.

The revision identity comes from the finalize response. If that response omits
the revision ID and content hash, the upload still succeeds with
`revision: null`. A later lookup could show a different writer's revision.

Not verified against the live API: whether the area root accepts its own file
area id as `folderId` (refused until it is), which `fileType` Dalux files non-IFC extensions under, and
which API-identity permissions allow uploads.

**Relay.** In the browser, uploads go through the same-origin relay
(`server/sources/dalux-relay-upload.ts`, see CORS above). A relay deployed
without those upload routes answers 405 to every upload step.
