# @ifc-lite/source-bimcollab

BIMcollab Documents `FileSourceProvider` for IFC, IFCZIP, IFCXML and IFCX.
The host supplies its existing BCF session; this package never starts OAuth or
stores tokens. A 401 throws `BimcollabHttpError` with
`reauthenticationRequired: true`; a 403 means no document access in the space.

```bash
npm install @ifc-lite/source-bimcollab
```

```ts
import {
  BimcollabProvider, RelayBimcollabTransport,
  spaceIdFromAccessToken, spaceLabelFromServerUrl,
} from '@ifc-lite/source-bimcollab';

// Supplied by the host: its BCF login (with refresh), the saved BCF server
// URL, and a fetch that can only reach the same-origin relay.
declare const getAccessToken: () => Promise<string>;
declare const savedBcfServerUrl: string;
declare const approvedRelayFetch: typeof fetch;

const session = {
  spaceGuid: spaceIdFromAccessToken(await getAccessToken()),
  spaceLabel: spaceLabelFromServerUrl(savedBcfServerUrl),
  getAccessToken,
};
const provider = new BimcollabProvider({
  session,
  transport: new RelayBimcollabTransport('/api/bimcollab', approvedRelayFetch),
  legacyDownloadFallback: true,
});
```

`spaceIdFromAccessToken` decodes claims only; it does not authenticate a JWT.
Invalid input returns an empty string. The URL helper accepts a single space
label under HTTPS `bimcollab.com`. The constructor rejects invalid session ids.

`@ifc-lite/source-bimcollab/lite` exports only `BIMCOLLAB_MANIFEST`,
`spaceIdFromAccessToken`, `spaceLabelFromServerUrl` and `isBimcollabServerUrl`,
so a host can import them eagerly and load the provider lazily on first use.

The default transport uses `ctx.fetch` and `/api/bimcollab` (option
`relayBaseUrl`, a same-origin absolute path); a host that validates
only upstream URLs (including the current viewer SourceHost) must inject a
host-approved same-origin fetch as shown above. Its upstream rewrite alone
cannot express the relay's two route families. Register the provider only when
a BIMcollab BCF session is available; surface login/refresh through that existing
host flow. Manifest auth is `preferences` with no fields because the host owns
authentication. No separate interactive auth UI is declared. The ifc-lite viewer
registers it on top of its saved BIMcollab BCF connection
(`VITE_SOURCE_BIMCOLLAB=false` turns it off), and its relay is `api/bimcollab.ts`
(handler `server/sources/bimcollab-relay.ts`).

Relay requests carry bearer authorization, omit cookies, reject redirects and
forward abort signals. `docs/<spaceGuid>/…` serves the public Documents API in
the EU and `docs/uk/<spaceGuid>/…` in the UK;
`space/<label>/index?locationId=N` and `space/<label>/download/<versionId>` serve
the legacy workaround. SAS downloads use `ctx.fetchPublic`, without bearer
headers; the host must enforce credential omission and the public-network
allowlist. Progress reports actual bytes through `DownloadOptions.onProgress`.

BIMcollab serves Documents from two regions, `api.eu.bimcollab.com` and
`api.uk.bimcollab.com`. Both transports and the relay reach only these two.
**UK support is built in but not yet confirmed on a real space**; it has only been
tested against fake servers.

No token claim or URL seen so far names a space's region, so a transport asks EU
first and then goes by EU's answer about the space itself (`project-structure`):

| EU answers | What the transport does |
| --- | --- |
| success | Stays with EU. |
| 404 | Asks UK, and reports UK's answer. |
| 403 | Asks UK once per space. Switches only if UK serves the space, otherwise reports the 403 and stays with EU. |
| 401, server error, network failure | Reports it. UK is not asked. |

Parallel requests share one question to UK. The region is remembered per space for
the life of the transport, so keep one transport per session. If the first request
is about a document and fails with 403 or 404, the space is checked the same way;
a failure of that check never replaces the answer about the document. UK spaces
need a relay with the `docs/uk/` route.

This has two consequences:

- The user's access token and space ID can reach a BIMcollab host outside the
  space's region: EU first for every UK space, and UK for an EU space after a 404
  or 403 from EU. `DirectBimcollabTransport` avoids it when given an origin.
- If EU answers 401 for a UK space, the user is told to sign in again although
  that does not help, and the space cannot be opened through the relay. What EU
  really answers for a UK space is not known yet.

Locations × projects map to projects with `locationId` and `locationName` metadata.
Every project offers a `root` container (documents attached to the project itself), then one leaf container per phase.
Listings page incrementally (maximum 100 raw documents); filtered pages may be
empty with a continuation cursor. Search runs `searchText` over the project level, then each phase, paging one container after another; every hit carries its real container.
Archived and confidential records are excluded. Revisions use public GUIDs.

If the Documents API reports that no download URL is available (404), the provider
tries the connected space's web app. The viewer also uses this route when the
API returns a valid HTTPS link outside the host's public download allowlist.
It discards that link and looks up the original document independently. Other
hosts can supply `canFetchPublicHost(hostname)` to opt into the same behavior.
Returning true still requires `ctx.fetchPublic` to authorize the request.
Invalid links, storage errors and failed public requests do not trigger a retry.

The fallback reads the
web-app indexes of numeric locations 1–100 in parallel batches (an empty location
reads like a missing one, so all are read), keeps every row belonging
to the project (by project name, or by phase name for phase-attached documents)
from every readable location, caches them for 60 seconds, and requires exactly
one document-number/version-number match across all of them. Location names are
never used to pick between candidates; an incomplete or over-limit index aborts.
Because the index names projects and phases only by name, the fallback requires the
project name to be unique among the user's accessible projects (otherwise it
refuses) and ignores phase-only rows whose phase name another project shares, so a
location outside the scan can make a document "not found" but never mistaken. It honors `allowDownload: false`. An inaccessible or ambiguous match fails
explicitly. The index exposes current versions only, so the fallback serves only a
document's current version; an older revision downloads only if the public
endpoint serves it, and is otherwise refused (never substituted). An index the
user is refused (403) or that does not exist (404) counts as an empty location;
a 401 surfaces as re-authentication, and any other index failure aborts the
fallback. Set `legacyDownloadFallback` to `false` to disable both fallback cases.

For Node/CLI, inject `new DirectBimcollabTransport(fetchFn)`. The optional second
argument pins a region by its origin, `https://api.eu.bimcollab.com` or
`https://api.uk.bimcollab.com`; any other origin throws. This supports public API
downloads without a relay. Legacy web-app downloads require the relay transport.

`watchRevisions` is omitted: `newVersionSinceDateTime` reports new versions but
cannot establish deletions or reconcile an initial tracked-ref baseline. The
manifest therefore declares `changeDetection: false`.

## Relay in the ifc-lite viewer

The viewer also serves `/api/bimcollab/*` through the same production-handler
pattern in Vite and on Vercel. It accepts a caller's OAuth bearer for enumerated
Documents API reads (`docs/<spaceGuid>/…` in the EU region,
`docs/uk/<spaceGuid>/…` in the UK region), streaming web-app downloads
(`space/<label>/download/<id>`), and a fixed, paged index request
(`space/<label>/index?locationId=<id>&projectId=<id>`; project is optional).
On `space/<label>/download/<id>`, redirects to allowlisted Azure Blob (`*.blob.core.windows.net`)
or BIMcollab (`*.bimcollab.com`, excluding the regional Documents API hosts) download hosts
are followed without the caller's bearer token or cookies; BIMcollab login redirects and
HTML 200 responses on both download and index endpoints map to `401`.
Index pagination follows DataTables `recordsFiltered` when present (falling back to
`recordsTotal`), contains only document/version identifiers, names and attachment
metadata; an index over 5,000 records is an error (never truncated), and an
unreadable record marks the result `incomplete`. Cookies are never forwarded and responses
are not cached. `BIMCOLLAB_RELAY_ALLOWED_ORIGINS` overrides the comma-separated
origin allowlist; defaults include `APP_URL` and registered BIMcollab callback
origins. Configure a Vercel WAF rate-limit rule on `/api/bimcollab`: holders of
valid tokens can otherwise consume deployment bandwidth through our egress IPs.

Tests use fake fetch only; no BIMcollab account or network access is needed.
