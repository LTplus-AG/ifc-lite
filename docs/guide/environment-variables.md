# Environment Variables

This page lists the environment variables that IFClite code reads and that no feature guide describes. Variables that a guide already covers are listed at the end, with a link to that guide.

`VITE_*` variables are read when the viewer is built. Vite compiles their values into the browser bundle, so never put a secret in one. The Vercel build script also reads a few non-`VITE_*` variables, such as `POSTHOG_CLI_API_KEY` and `VERCEL_SOURCEMAPS`; set those in the build environment (see [Vercel build script](#vercel-build-script)). All other variables are read at run time by a server, a CLI or a Rust process.

## Viewer build (`VITE_*`)

| Variable | Default | Effect |
|---|---|---|
| `VITE_LLM_PROXY_URL` | `/api/chat` | Proxy endpoint the viewer's AI features send free-model requests to (assistant, workflow creation, table suggestions, clash classification). |
| `VITE_LLM_FREE_MODELS` | none | Comma-separated model ids offered as free models through the proxy. Without it no free model is configured, and users add their own API key in Settings. |
| `VITE_LLM_IMAGE_MODELS` | none | Comma-separated free-model ids that accept images. Without it, free models accept no images. |
| `VITE_LLM_FILE_ATTACHMENT_MODELS` | none | Comma-separated free-model ids that accept file attachments. Without it, every free model accepts them. |
| `VITE_GOOGLE_MAPS_KEY` | none | Google Maps key with the Map Tiles API. With it, users of the 3D World can also choose Google's [photorealistic tiles](./site-context.md#photorealistic-tiles). Read [Google Maps in the 3D World](#google-maps-in-the-3d-world) before you set it. |
| `VITE_SOURCE_BIMCOLLAB` | on | `false` removes the BIMcollab Documents source, for a deployment without the `/api/bimcollab` relay. |
| `VITE_SERVER_URL` | none | Older name for `VITE_IFC_SERVER_URL`. Used only when `VITE_IFC_SERVER_URL` is not set. |
| `VITE_BCF_APP_<PRESET>_CLIENT_ID` | none | OAuth client id the deployment registered with a BCF server vendor. |
| `VITE_BCF_APP_<PRESET>_REDIRECT_URI` | `<viewer origin>/oauth/bcf/callback` | Only when the vendor registered a different redirect URI. |
| `VITE_SOURCEMAP` | off | `1` makes `vite build` emit production source maps. On Vercel the build script decides this itself and ignores an inherited value (see below). |
| `VITE_BUNDLE_ANALYSIS` | off | `1` makes `vite build` write `bundle-analysis.json` (chunk and module sizes) into the output. |
| `VITE_ARCGIS_API_KEY` | none | API key of an ArcGIS Location Platform account with the basemaps privilege. With it, the 3D World shows sharp satellite images close up where there are no open ones, instead of the street map. Read [Satellite images from Esri](#satellite-images-from-esri) before you set it. |

The two capability lists apply only to free models; models used with your own API key have fixed capabilities. Outside the browser (in Node, for tests), the model list also falls back to the unprefixed `LLM_FREE_MODELS`, `LLM_IMAGE_MODELS` and `LLM_FILE_ATTACHMENT_MODELS`.

`VITE_CESIUM_ION_TOKEN` is no longer read. The 3D World works without a token, on open terrain, ground images and buildings. A deployment that set the variable loses Cesium World Terrain, Bing imagery and photorealistic tiles for its users; each user can bring them back with a [token of their own](./exporting.md#keep-a-token-for-the-3d-world). Remove the variable from your build.

`VITE_SOURCEMAP` and `VITE_BUNDLE_ANALYSIS` are read from the shell environment of the build, not from a `.env` file.

`<PRESET>` is one of `ACONEX_AMERICAS`, `ACONEX_ASIA`, `ACONEX_AUNZ`, `ACONEX_EUROPE`, `ACONEX_HONGKONG`, `ACONEX_CHINA`, `ACONEX_SAUDI`, `ACONEX_UK`, `BIMCOLLAB`, `BIMDATA`, `BIMTRACK`, `CATENDA`, `DALUX`, `OPENPROJECT` or `STREAMBIM`. The buildagil preset uses `VITE_BUILDAGIL_CLIENT_ID` instead. See [BCF OAuth token relay](#bcf-oauth-token-relay) below for confidential BIMcollab clients.

### Google Maps in the 3D World

Before you set `VITE_GOOGLE_MAPS_KEY`:

1. **Limit the key.** Visitors can read it in the page. Allow it only for your site's address
   and only for the Map Tiles API.
2. **Set the daily limit to 30.** In the Google Cloud Console, open **Google Maps Platform >
   Quotas > Map Tiles API** and set the root tileset requests (`GetRootTileset`) per day to
   30. This one limit holds for all visitors of the site together, and needs no server of
   yours. Google stops at it and starts again at midnight Pacific time. Visitors then get
   the open 3D World and a notice. The viewer cannot set or replace this limit: it only
   avoids needless loads, with one root request per page for almost three hours. A Google
   budget is no replacement, because it only sends an alert.

   The first 1,000 loads a month are free, so 30 a day stay free. But this allowance counts
   for the **whole Google billing account**: other sites and projects on it use it up too.
3. **Check the billing country.** Google refuses these tiles (HTTP 403) to billing accounts in
   the European Economic Area. That also applies to an EEA customer who builds the viewer
   with a key of their own. Switzerland is not in the EEA.
4. **Add the logo.** Google's logo is a trademark and not part of this repository. On Vercel
   (`scripts/vercel-build.sh`), setting `VITE_GOOGLE_MAPS_KEY` automatically downloads Google's
   official
   [attribution assets](https://developers.google.com/static/maps/documentation/images/Google_Maps_Attribution_Assets.zip),
   verifies the archive SHA-256 checksum, and extracts `GoogleMaps_Logo_WithDarkOutline.svg`
   unchanged to `apps/viewer/public/assets/google-maps-logo-outlined.svg` before the build. If
   the download or checksum check fails, the build logs a warning and continues with the text
   fallback `"Google Maps"`. For non-Vercel builds, copy `GoogleMaps_Logo_WithDarkOutline.svg`
   from that archive, unchanged, to `apps/viewer/public/assets/google-maps-logo-outlined.svg`
   before the build, or serve it at `/assets/google-maps-logo-outlined.svg`. Git ignores this
   file. The viewer shows it 18 px high with the distance Google asks for. Without the file,
   the text "Google Maps" stands there. Google wants the logo wherever it fits.

While Google Maps is shown, the viewer itself makes sure that no other map is visible, that no
height or position is read from Google's surface, and that no viewport image is exported. If
you change the viewer, keep these rules; they come from Google's
[terms](https://cloud.google.com/maps-platform/terms) and
[policies](https://developers.google.com/maps/documentation/tile/policies).

### Vercel build script

`scripts/vercel-build.sh` builds the viewer on Vercel. Set these in the Vercel project environment:

| Variable | Default | Effect |
|---|---|---|
| `POSTHOG_CLI_API_KEY`, `POSTHOG_CLI_ENV_ID` | none | With both set, the build makes source maps, uploads them to PostHog with `posthog-cli` and deletes them from the output. Only on a builder with at least 12 GB of RAM. `POSTHOG_CLI_HOST` sets the PostHog host for `posthog-cli`. |
| `VERCEL_SOURCEMAPS` | none | `1` forces source maps on, `0` forces them off, whatever the keys and RAM. |
| `VERCEL_NODE_MAX_OLD_SPACE_MB` | `5120`, less on a builder under 7 GB | Node heap cap for the bundle step. A larger `--max-old-space-size` already in `NODE_OPTIONS` is replaced. |
| `TURBO_TOKEN`, `TURBO_TEAM` | none | With both set, the build uses the Turborepo remote cache. |

When `VITE_GOOGLE_MAPS_KEY` is non-empty, `scripts/vercel-build.sh` also fetches and verifies
Google's official attribution assets archive for the viewer build and stages
`GoogleMaps_Logo_WithDarkOutline.svg` at `apps/viewer/public/assets/google-maps-logo-outlined.svg`
(falling back to the text attribution on download or checksum error).

### Satellite images from Esri

Before you set `VITE_ARCGIS_API_KEY`:

1. **Limit the key.** Visitors can read it in the page. Give it only the basemaps privilege
   (`premium:user:basemaps`) and allow it only for your site's address.
2. **Leave pay-as-you-go off.** It is off for new accounts. Then the service stops at the free
   limit and costs nothing, and the viewer shows the street map with a notice.

Esri counts the images the viewer loads: the first 2,000,000 a month are free, for the whole
account. A visitor who turns around a building, zooms out and moves about uses roughly 650 to
800 of them, so this covers about 2,500 to 3,000 such visits. Long visits use up to three times
as many. Images that the browser still has are not counted. The viewer does not use Esri's
sessions, of which 1,000 a month are free.

!!! warning "Before anyone turns pay-as-you-go on"
    Change the viewer back to billing by session first. Above the free limits, a visit costs
    about 25 times as much by image as by session, at Esri's
    [prices](https://location.arcgis.com/pricing/) of December 2026. No setting does this; it
    needs a change of `satellite-images.ts`.

Without a key nothing changes: visitors see the street map close up, and Esri is never asked.

## Viewer deployment functions

The viewer deployment ships serverless functions under `api/` at the repository root. Their server-only variables are:

### Free-model chat proxy (`/api/chat`)

The proxy forwards free-model requests to an OpenAI-compatible endpoint and counts daily requests per client IP address in a Postgres database (Neon). The key is a hash of the IP, so clients behind the same public IP share one quota. It refuses any model that is not in `LLM_FREE_MODELS`.

| Variable | Required | Effect |
|---|---|---|
| `LLM_API_BASE` | yes | Base URL of the upstream API. The proxy posts to `<base>/chat/completions`. |
| `LLM_API_KEY` | yes | API key for that endpoint. |
| `LLM_FREE_MODELS` | yes | Comma-separated model ids the proxy accepts. Keep it in step with `VITE_LLM_FREE_MODELS`. |
| `LLM_FREE_DAILY_LIMIT` | yes | Free requests per client IP per day. Over the limit the proxy answers `429`. |
| `APP_URL` | yes | The viewer's origin. Requests from it are allowed. |
| `APP_ALLOWED_ORIGINS` | no | Further allowed origins, comma-separated. |
| `DATABASE_URL` | yes | Postgres connection string. The proxy creates its `llm_chat_usage` table when it is missing. |
| `LLM_DEBUG_CREDITS` | no | `1` logs usage accounting events. They are also logged whenever `NODE_ENV` is not `production`. |

### Dalux relay (`/api/dalux`)

| Variable | Default | Effect |
|---|---|---|
| `DALUX_RELAY_ALLOWED_ORIGINS` | `APP_URL` | Comma-separated origins allowed to call the relay. |

### BIMcollab Documents relay (`/api/bimcollab`)

| Variable | Default | Effect |
|---|---|---|
| `BIMCOLLAB_RELAY_ALLOWED_ORIGINS` | `APP_URL` and the origins of the registered BIMcollab redirect URIs | Comma-separated origins allowed to call the relay. |

Both relay variables **replace** their defaults. For example, to allow a
production viewer and a preview on the Dalux relay, set the following in
the deployment's server environment.

```ini
DALUX_RELAY_ALLOWED_ORIGINS=https://viewer.example.com,https://preview.example.com
```

For HTTP 403 with `Origin not allowed`, compare the browser's `Origin` header
with the list, including scheme and port. Omit paths and trailing slashes.
Unset the override to restore the defaults. An empty string leaves the list
empty.

### BCF OAuth token relay

IFClite’s production BIMcollab client (`4e5649c2-6ea1-4736-8abc-8a91bbefcde3`)
is confidential. BIMcollab rejects code exchange and refresh without its secret.
Set the public and server variables below on the Vercel project and redeploy
for both sets to take effect. The popup uses PKCE. The same-origin relay at
`/api/bcf/oauth/token` (`api/bcf/oauth/token.ts`, handled by
`server/bcf/oauth-token-relay.ts`) adds the server-held client ID and secret.
The session records the relay so later refreshes use it too.

Send `grantType` set to either `authorization_code` (`tokenUrl`, `code`,
`redirectUri`, `codeVerifier`) or `refresh_token` (`tokenUrl`, `refreshToken`)
as same-origin `application/json` POSTs from an allowlisted `Origin`.
`tokenUrl` must match `https://<space>.bimcollab.com/identity/connect/token`
(one DNS label, no userinfo, port or query), and `redirectUri` must be on the
server's allowlist. The relay caps the request body, never follows redirects,
times out the upstream call, answers with `Cache-Control: no-store`, and trims
vendor errors to `error` / `error_description`.

A caller with a refresh token, or a code and its verifier, can redeem them
through the relay. Set a Vercel WAF rate limit on `/api/bcf/oauth/token`.

| Variable | Kind | Value |
|---|---|---|
| `VITE_BCF_APP_BIMCOLLAB_CLIENT_ID` | public (compiled into bundle) | the client id |
| `VITE_BCF_APP_BIMCOLLAB_TOKEN_RELAY` | public (compiled into bundle) | `/api/bcf/oauth/token` |
| `BCF_BIMCOLLAB_CLIENT_ID` | server-only | the same client id |
| `BCF_BIMCOLLAB_CLIENT_SECRET` | server-only (mark *Sensitive*) | the client secret |
| `BCF_BIMCOLLAB_REDIRECT_URIS` | server-only, optional | comma-separated; defaults to the registered callbacks (`https://www.ifclite.com/oauth/bcf/callback`, `http://localhost:5000/oauth/bcf/callback`) |
| `BCF_TOKEN_RELAY_ALLOWED_ORIGINS` | server-only, optional | comma-separated; defaults to the redirect URIs' origins |

Never give the secret a `VITE_` prefix; only `VITE_*` values reach browser code
(the bundle test fails if a secret leaks). If the server-only pair is missing,
the relay answers `503 relay_not_configured` before contacting BIMcollab and
the viewer falls back to a public-client exchange, which fails with
`invalid_client` for a confidential client.

For local testing, use a confidential BIMcollab client registered for
`http://localhost:5000/oauth/bcf/callback`. Put both pairs in
`apps/viewer/.env.local` (gitignored) or your shell environment:

```ini
VITE_BCF_APP_BIMCOLLAB_CLIENT_ID=<issued client id>
VITE_BCF_APP_BIMCOLLAB_TOKEN_RELAY=/api/bcf/oauth/token
BCF_BIMCOLLAB_CLIENT_ID=<issued client id>
BCF_BIMCOLLAB_CLIENT_SECRET=<the secret; never commit it>
```

Build once (`pnpm build`) and run `pnpm exec vite --port 5000 --strictPort` in
`apps/viewer`, then open `http://localhost:5000` (not `127.0.0.1`, so the
origin matches the default allowlist). The dev server serves
`/api/bcf/oauth/token` with the same handler and reads `BCF_*` in Node.

For the sign-in steps, see [Viewer Integration](bcf.md#viewer-integration).

See the [buildagil package README](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/source-buildagil/README.md) for `BUILDAGIL_*`.

## CLI and MCP server

| Variable | Effect |
|---|---|
| `DEBUG` | Any value prints the stack trace when `ifc-lite` or `ifc-lite-mcp` exits on an error. `ifc-lite --debug` does the same. |
| `IFC_DEBUG` | `true` turns on the info and debug logs of the parser and data packages in Node. In a browser, set `localStorage.IFC_DEBUG = 'true'` instead. |
| `IFC_LITE_REGISTRY_TOKEN` | Bearer token for `ifc-lite layer push` when `--token` is not given. |
| `USER`, `USERNAME` | Author recorded by `ifc-lite layer publish`, `merge`, `revert` and `rebase` when `--principal` is not given (for `rebase`, only when the candidate layer has no author). `unknown` when neither is set. |
| `XDG_CONFIG_HOME` | On Linux, `ifc-lite mcp install --client claude-desktop` writes `$XDG_CONFIG_HOME/Claude/` (default `~/.config/Claude/`). |

## Project templates

The example scripts that `create-ifc-lite` writes for the `server` and `server-native` templates (`src/example.ts`, `src/example-stream.ts`) read `SERVER_URL`, the processing server to call. The default is `http://localhost:3001` for `server` and `http://localhost:8080` for `server-native`.

## Collaboration server

See [Collaboration Server](./collab-server.md#configuration) for the complete configuration, including signing and storage.

| Variable | Default | Effect |
|---|---|---|
| `PORT` | `1234` if both ports are unset | The relay uses `COLLAB_PORT` first, then `PORT`. |
| `COLLAB_IDLE_UNLOAD_MS` | `300000` (5 min) | Unload a room after it has had no peers for this long. It reloads from disk on the next connect. `0` turns unloading off. |
| `COLLAB_TRUST_PROXY` | off | `1` or `true` trusts `X-Forwarded-For` for the token-mint rate limit (only with `COLLAB_TOKEN_SECRET`). Set it only behind a reverse proxy you control. |
| `COLLAB_BLOB_GC` | on | `0` or `false` turns off the sweep that deletes unreferenced geometry blobs. |
| `COLLAB_BLOB_GC_INTERVAL_MS` | `21600000` (6 h) | Time between sweeps in milliseconds, from `1` to `2147483647`. The first sweep runs at startup when enabled. |
| `COLLAB_BLOB_GC_GRACE_MS` | `86400000` (24 h) | Minimum age before an unreferenced blob is deleted. At least `60000`. |
| `COLLAB_LAYER_REGISTRY` | off | `1` or `true` turns on the layer registry. It stores its data in `COLLAB_DATA_DIR`. |
| `COLLAB_REGISTRY_TOKEN` | unset | Dedicated operator bearer credential. An enabled registry returns `401` when this credential is unset. |
| `COLLAB_REGISTRY_WEBHOOK_URL` | none | URL the layer registry notifies of changes. |
| `COLLAB_REGISTRY_WEBHOOK_SECRET` | none | Secret for that webhook. Used only with `COLLAB_REGISTRY_WEBHOOK_URL`. |

The relay validates both durations even with `COLLAB_BLOB_GC=0`. If it
refuses to start with a `[blob-gc]` error, set the named variable in
milliseconds or unset it to restore the default. For an enabled registry,
`COLLAB_REGISTRY_TOKEN` must differ from `COLLAB_TOKEN_SECRET` or startup
also fails.

## Cloud gateway

| Variable | Default | Effect |
|---|---|---|
| `CLOUD_INSECURE_LOCALHOST` | off | `true` lets `CLOUD_VIEWER_ORIGIN` be an `http:` origin on `localhost`, `127.0.0.1` or `[::1]`, for local testing. With it set, a non-local origin is refused. |

The other `CLOUD_*` variables are in the [gateway deployment instructions](https://github.com/LTplus-AG/ifc-lite/blob/main/deploy/cloud/railway.md).

## Rust geometry and export switches

These are read by the Rust crates. The geometry switches are read once per process; `IFC_LITE_GLB_STREAM_THRESHOLD_MB` is read on each GLB export. A WebAssembly build has no process environment, so the defaults always apply there. They are for diagnosing geometry and tuning native runs.

| Variable | Default | Effect |
|---|---|---|
| `IFC_LITE_CSG_BUDGET` | `500000` | Per-boolean cap on exact-arithmetic escalations. Over the cap the cut falls back to a box cut. `0` removes the cap and also the per-element cap. Overrides the value the code sets. |
| `IFC_LITE_CSG_ELEMENT_BUDGET` | `100000` | The same cap summed over all booleans of one element, on the batched geometry path. `0` removes it. Ignored when the per-boolean cap is off. |
| `IFC_LITE_FAST_CUT_RATIO` | `0.10` | In the low preview tessellation tiers, skip a cut whose cutter is smaller than this fraction of its host. |
| `IFC_LITE_VOID_2D` | on | `0` turns off the 2D opening subtraction path. |
| `IFC_LITE_PRISM_CUT` | on | `0` turns off the analytic prism subtraction path. |
| `IFC_LITE_VOID_UNION` | on | `0` turns off the union of coaxial and overlapping openings before cutting. |
| `IFC_LITE_RECT_PARAM` | on | `0` turns off the parametric rectangular-opening path. `IFC_LITE_RECT_FAST=0` turns off this path as well. |
| `IFC_LITE_HALFSPACE_CAP_OFF` | unset | Any value stops closing the cut face of an unbounded `IfcHalfSpaceSolid` difference. |
| `IFC_LITE_DEDUP_EXTRA` | off | `1` extends geometry content de-duplication to more item types. |
| `IFC_LITE_GLB_STREAM_THRESHOLD_MB` | `64` | Input size above which GLB export uses the streaming assembler. `0` never streams. |

Each `0` switch turns off one fast path, and its cases go to the general path instead. Leave them unset for production. [Mesh Determinism](../architecture/mesh-determinism.md) describes `IFC_LITE_RECT_FAST`, `IFC_LITE_LOCAL_FRAME` and `IFC_LITE_DISABLE_DEGENERATE_BACKSTOP`.

## Tests

| Variable | Effect |
|---|---|
| `IFC_LITE_REQUIRE_FIXTURES` | `1` makes Rust tests fail when a catalogued fixture is missing instead of skipping. `0` or empty skips. Any other value fails. CI sets `1`. |
| `IFC_LITE_ALLOW_MISSING_CONTEXT_WASM` | `1` lets the `tiles3d`, `site-context` and CLI tests that need the tiles3d context WASM skip when it was not built. Otherwise a missing file fails them. CI sets `1` only in the advisory package-test job, whose build has no `wasm-pack`. The revert oracle sets it for a test file it cannot run without the WASM. |
| `IFC_LITE_REQUIRE_FRESH_WASM` | `1` makes the engine and tiles3d WASM builds fail when `wasm-pack` is missing, instead of keeping the files already on disk. The release build, CI's cached WASM build, and `scripts/vercel-build.sh` on from-source deploys set it. |
| `IFC_LITE_REQUIRE_WASM_RUNTIME` | `1` makes `@ifc-lite/wasm#build` and `@ifc-lite/tiles3d#build` fail when required runtime JS/WASM assets are missing (disallowing the `.d.ts`-only soft-skip while still allowing a complete prebuilt runtime on disk), and keys their Turbo cache entries separately from wasm-free `typecheck` runs. `scripts/vercel-build.sh` sets it for all Vercel viewer deploys (`apps/viewer` and `apps/viewer-embed`). |
| `IFCLITE_TRIANGULATION_ALT` | Any value switches triangulation to the second ear-clipper. It has an effect only when the `ifc-lite-geometry` crate is built with the test-only `triangulation-alt` feature. |

## Covered in other guides

| Area | Where |
|---|---|
| Processing server (`IFC_*`, `IFC_MEM_BUDGET_MB`, ...) | [Server Guide](./server.md) |
| Viewer configuration, processing server URL (`VITE_VIEWER_CONFIG_URL`, `VITE_IFC_SERVER_URL`, `VITE_USE_SERVER`) | [Configuring a Deployment](./viewer-deployment-config.md), [Server Guide](./server.md) |
| Collaboration (`COLLAB_*`, `VITE_COLLAB_*`) | [Collaboration Server](./collab-server.md) |
| Cloud storage (`VITE_CLOUD_HOSTED`, `VITE_AUTODESK_HOSTED`) | [Cloud storage](./cloud-sources.md) |
| Analytics (`VITE_POSTHOG_*`) | [Privacy](./privacy.md) |
| Local registry demo (`IFC_REGISTRY_TARGET`; the build derives `VITE_REGISTRY_ADDRESS` from it) | [Model Registry](./local-registry.md) |
| BCF outbox (`IFCLITE_BCF_OUTBOX_DIR`) | [MCP for AI Agents](./mcp.md), [CLI Toolkit](./cli.md) |
| Retained engine (`IFCLITE_RETAINED_ENGINE`) | [CLI Toolkit](./cli.md) |
| Source packages (`VITE_AUTODESK_CLIENT_ID`, `VITE_BUILDAGIL_CLIENT_ID`, ...) | Each `packages/source-*` README |
