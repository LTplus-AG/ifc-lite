# @ifc-lite/oauth-pkce

## 0.3.1

### Patch Changes

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13449](https://github.com/LTplus-AG/ifc-lite/pull/13449) [`60a6c55`](https://github.com/LTplus-AG/ifc-lite/commit/60a6c55434057288e6308815ce45470c34b66a3c) Thanks [@louistrue](https://github.com/louistrue)! - Decompose stored token-set parsing and validation out of `token-manager.ts` into `stored-token-set.ts` and annotate the intentional non-JSON catch in `token-exchange.ts` with `swallow-ok:` (no public API or behavior changes).

## 0.3.0

### Minor Changes

- [#6824](https://github.com/LTplus-AG/ifc-lite/pull/6824) [`7c00fad`](https://github.com/LTplus-AG/ifc-lite/commit/7c00fadaf7bb702f8fe3d9a98541bd1d3db2d3b2) Thanks [@louistrue](https://github.com/louistrue)! - Extend source contracts with resource kinds, artifact filenames, availability reasons, preparation progress, provider file filters and cancellable sign-in. OAuth callback waits accept an AbortSignal and release channel resources on cancellation. Preserve optional projected IFCX placement in parse results.

## 0.2.0

### Minor Changes

- [#2632](https://github.com/LTplus-AG/ifc-lite/pull/2632) [`79105ff`](https://github.com/LTplus-AG/ifc-lite/commit/79105ff1e8a24a4d3e018595f026769813a0217d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `@ifc-lite/oauth-pkce`: browser OAuth 2.0 Authorization Code + PKCE (RFC 7636) for a public client (no client secret). Provides PKCE code_verifier/code_challenge generation via Web Crypto, authorization-URL construction with CSRF `state` validation and redirect-origin validation, authorization-code and refresh-token exchange, and a `TokenManager` that persists tokens behind a caller-supplied storage interface and de-duplicates concurrent refreshes onto a single in-flight request.
  
  This is shared plumbing for upcoming OAuth-based file-source providers (Google Drive, Dropbox, SharePoint/OneDrive); it does not implement or register any provider itself.
  
  `@ifc-lite/oauth-pkce` 0.1.0 was published manually to establish the package and its OIDC trusted publisher, so this release is 0.2.0. Relative to 0.1.0 it:
  
  - Fixes two races in `TokenManager` where `clear()` or `setTokens()` landing while `getValidAccessToken()` was still reading storage was not seen by that call. The session identity a refresh checks itself against is now captured before the storage read rather than after it, so a sign-out or a new sign-in that lands during the read disarms the refresh instead of being adopted by it. Previously, `clear()` during that window left a freshly refreshed token set written back under the key the user had just signed out of (and handed its caller a live access token), and a new sign-in during that window could be overwritten by the previous session's refresh.
  - Corrects the `AuthorizationRequestConfig.extraParams` docstring (the extras are applied *first* and then overwritten by the protocol parameters — the previous "Applied last" described the opposite mechanism) **and** closes the one gap in the override protection it promised: `scope` is the only protocol parameter whose write is conditional (`if (config.scope)`), so with `config.scope` unset or empty an `extraParams.scope` was not overwritten and *was* sent. A `scope` entry in `extraParams` is now dropped outright, so the documented "an extra can never decide a protocol parameter" holds without exception.
  - Makes `requestToken` validate the optional fields of a token response instead of copying them through untyped. A provider sending a non-string `refresh_token` previously produced a stored entry that `TokenManager`'s own shape guard rejected on read, so a *successful* sign-in read back as "never signed in" with nothing naming the cause; it is now reported as a `TokenExchangeError` at the exchange. Non-string `scope`/`token_type` are dropped rather than failing the sign-in, since nothing reads them.
  - Bounds and strips provider-supplied `error`/`error_description` text before interpolating it into an error message, on both the authorization-callback and token-endpoint paths. That text is attacker-reachable with no valid `state` required, and was previously copied verbatim — unbounded length, newlines and terminal escape sequences included — into messages that land in logs and bug reports.
  - Makes `TokenManager` validate the shape of a persisted token entry before using it, so a corrupt or truncated entry is reported as "no session" instead of producing an `Authorization: Bearer undefined` request. A whitespace-only access token now also counts as unusable rather than producing `Authorization: Bearer    `.
  - Rejects a whitespace-only `access_token` at the exchange as well, on both the authorization-code and refresh-token grants. The two ends disagreed: the exchange rejected only an *empty* string while the storage guard rejects any blank one, so a provider answering `"access_token": "   "` produced a sign-in that succeeded, persisted, and was then read back as "no session" on the very next call. The user saw sign-in complete and was immediately signed out, with nothing naming the cause; on the refresh grant the same string signed out a working session mid-use. A token that merely has surrounding whitespace is still passed through byte-for-byte, since only a wholly blank value is unusable.
  - Rejects a non-integer `byteLength` in `generateCodeVerifier`. `NaN` passed the previous range check (both comparisons against `NaN` are false) and `new Uint8Array(NaN)` is empty, so it silently produced an empty `code_verifier`.
  - Drops `base64UrlEncode` from the public entry point. It is an internal helper behind the PKCE primitives, not part of any OAuth contract, and it is cheaper to remove it before 0.2.0 than to keep it working forever.

- [#2633](https://github.com/LTplus-AG/ifc-lite/pull/2633) [`c706f34`](https://github.com/LTplus-AG/ifc-lite/commit/c706f3452df4ab64a17966d5e965cf6518ccd417) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `@ifc-lite/source-msgraph`: a Microsoft Graph (OneDrive/SharePoint) file-source provider implementing `FileSourceProvider` from `@ifc-lite/plugin-api`. Browses the signed-in user's OneDrive (folders and files), lists version history, and downloads the current revision of a file via Graph's pre-signed `@microsoft.graph.downloadUrl` — never `GET .../content` directly, which 302-redirects in a way a browser can't follow under a CORS preflight.
  
  Authentication is delegated OAuth 2.0 Authorization Code + PKCE (`@ifc-lite/oauth-pkce`), scope `offline_access https://graph.microsoft.com/Files.Read` — no admin consent required, no client secret. No client ID is committed; it's a required, non-secret `clientId` preference the deployment configures (see the package README for what to register in Azure AD).
  
  Registered alongside `@ifc-lite/source-dalux` in the viewer's `createRegisteredProviders()`.
  
  The popup handoff is a `BroadcastChannel` from the redirect page, not the usual `popup.closed`/`popup.location` poll. A host that serves `Cross-Origin-Opener-Policy: same-origin` (the viewer does, for `SharedArrayBuffer`) has its opener link severed by the cross-origin authorization hop: `popup.closed` reads `true` while the popup is visibly open, so the poll loop rejects every sign-in as "cancelled" before the user has even consented. The viewer now serves the redirect path as a small static page (`apps/viewer/public/oauth/msgraph/callback.html`, routed in dev by `apps/viewer/vite-plugins/oauth-callback.ts` and in production by a `vercel.json` rewrite) instead of letting the SPA fallback boot a second copy of the whole application inside the popup.
  
  Because that failure is a property of the popup being cross-origin rather than of any one provider, the waiting side ships as `waitForOAuthCallback` (plus the `OAUTH_CALLBACK_CHANNEL` name and its `OAuthCallbackMessage` shape) in `@ifc-lite/oauth-pkce`, so every provider built on that package shares one implementation. Messages are routed by the sign-in attempt's `state`, which is what keeps two concurrent sign-ins from completing each other's flow; `parseAuthorizationCallback` still performs the authoritative CSRF check. One consequence is deliberate: cancellation is no longer detectable, because `popup.closed` is the only signal a browser gives for it and that is exactly what COOP made unusable, so closing the popup now waits out the timeout.
