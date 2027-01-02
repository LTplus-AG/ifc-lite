# Cloud storage

Cloud storage covers Dropbox, OneDrive and the other connected file sources. Open **Open from cloud storage** in the viewer to choose one. On a hosted deployment with vendor sign-in enabled, select **Sign in** beside Autodesk, Dropbox or OneDrive. Complete the vendor's account selection and consent screen, then return to IFClite to browse and load files. End users do not enter access tokens, client IDs or app secrets.

Click a connected source's name to expand its browser. Star a provider to pin it above other sources; the first connected pinned provider opens automatically when the panel returns. Provider pins stay in this browser. Favorite folders and files remain scoped to the signed-in account and appear above the sources, with favorite folders also available at the top of their file area.

A Load batch appears in **Activity** while source files download. **Cancel** stops that batch's remaining downloads; files already sent for loading are kept. The row reports **Partial** when cancellation or a download failure follows successful dispatches, **Failed** when every download fails, and **Cancelled** when cancelled before any dispatch. **Completed** means all files were sent to the model loader; each model's loading row reports its later parse and geometry outcome.

Back from a favorite shortcut returns to the source overview after leaving its file area. Expand the source's name to browse or search other projects. When entering through the project list, Back returns to that list; personal drives skip the redundant single-account selection.

Use **Find a model across folders** at a provider's root to search files before opening a folder. Search uses the vendor search API when available and otherwise searches listed file names without downloading models. It follows accessible project and file pages; **Continue searching** fetches further results rather than silently truncating them. Sources that can only discover projects search their known projects; use the separate project search or URL field to discover others. Folder search still searches the selected project. File details show provider metadata before import; IFClite does not fabricate model thumbnails or fetch geometry in the background.

Dropbox reads the signed-in account's files. OneDrive reads the signed-in user's own drive, for either a personal Microsoft account or a work/school account whose administrator permits consent. Hosted OneDrive does not browse other SharePoint sites or document libraries. Autodesk lists only projects and exchanges that the signed-in account can access; a successful sign-in with an empty list means there are no accessible projects in that source. Tenant administrators may need to approve an application before users can access their organisation's data.

IFClite requests read access. Cloud credentials remain on the backend, in a session identified by a secure HttpOnly cookie. Files download through the gateway; vendor access tokens and signed download URLs are not sent to the viewer. Sign out ends the IFClite cloud session. It does not sign the user out of the vendor's other applications.

Hosted imports pass model bytes through IFClite services. Native Forma and Data Exchange resources are converted on the server before loading in the browser; Data Exchange uses the configured Windows worker. See [Privacy](privacy.md#what-flows-over-the-network) for the data flow and temporary artifact handling.

If the browser blocks the sign-in popup, IFClite continues sign-in in the current tab and returns to the previous viewer route. This reloads the viewer; save local work before signing in with a popup blocker enabled. Only an expiring transaction state and return location are kept in session storage, and they are removed when the viewer resumes. Closing a popup may leave the attempt waiting because browser isolation prevents reliable detection; use **Cancel sign-in** or wait for the timeout before trying again.

Deployment administrators configure the vendor applications on the cloud gateway and enable `VITE_CLOUD_HOSTED=true` for the viewer build. The viewer must proxy `/api/cloud/dropbox/*` and `/api/cloud/msgraph/*` to the configured gateway on the same public origin. Register the exact `/api/cloud/{vendor}/callback` URLs with the vendors and serve the matching `/oauth/{vendor}/callback` static pages. Follow [the gateway deployment instructions](https://github.com/LTplus-AG/ifc-lite/blob/main/deploy/cloud/railway.md). Autodesk uses its separate `VITE_AUTODESK_HOSTED=true` gateway configuration.

The cloud session ends when the gateway restarts. Reconnect if IFClite reports that it expired. Autodesk refreshes its gateway session before Sign in, Sign out and other mutations, so idle expiry or a restart does not require reloading the viewer to reconnect or sign out. Unconfigured sources explain that an administrator needs to enable the application. Failed sign-out keeps the account visible so users can retry.

Self-hosted deployments without `VITE_CLOUD_HOSTED=true` retain the direct SDK sign-in setup described in the [Dropbox package](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/source-dropbox/README.md) and [Microsoft Graph package](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/source-msgraph/README.md). Dalux currently uses the vendor's API credentials; hosted OAuth for Dropbox and Microsoft does not change that source.

Two more sources are built in:

- **BIMcollab Documents** opens models from the BIMcollab space you connected for BCF, with no second sign-in. The saved BCF connection must point at a BIMcollab server and its access token must carry the space ID; any other BCF server or an opaque token leaves the source disconnected. Spaces in BIMcollab's EU region are supported. Support for the UK region is built in but not yet confirmed on a real space. IFClite cannot tell the region in advance: it asks the EU region first, and then the UK region if the EU does not have the space or refuses access, so your access token and space ID can reach both. Documents API requests go through the same-origin `/api/bimcollab` relay. The viewer fetches allowed Azure Blob links without your session credentials. If the link points to a blocked host, the viewer discards it and asks the connected space for the current version through the relay. This requires a unique match and download permission. An unavailable earlier revision is never replaced with the current model. Set `VITE_SOURCE_BIMCOLLAB=false` to hide it on a deployment without that relay. See the [BIMcollab package](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/source-bimcollab/README.md).
- **buildagil** appears only when the build sets `VITE_BUILDAGIL_CLIENT_ID`. Sign-in also needs the `/api/buildagil` relay to hold the matching `BUILDAGIL_CLIENT_ID`. See the [buildagil package](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/source-buildagil/README.md) for the relay variables.

## Autodesk cloud sources

Open **Cloud storage** from the Coordinate group and select **Autodesk Forma / Data Exchange**. The viewer administrator configures either a public APS application ID for static sign-in or a same-origin hosted session service. Hosted mode keeps Autodesk tokens on the server. Static mode keeps tokens in memory and requires sign-in after a reload. A cancelled sign-in cannot complete the pending transaction.

Browse account projects and choose **Forma Data Management files** or **Data Exchanges**. For Forma Site Design, paste a Forma site link in the project entry. IFC, IFCX/IFC5 and GLB files download through the normal loader, pinned to the listed revision. Unsupported resources show an explanation. **Cancel download** stops the active batch; completed models remain loaded.

The hosted service includes a Rust Forma proposal importer and a Windows Autodesk SDK Data Exchange exporter. Enable them with absolute executable paths in the service configuration. The details panel offers file/proposal version selection; whole-exchange IFC export supports the current version only. Generated resources remain disabled when their native importer is not configured. Configuration, deployment limits, current capabilities and the live-account verification checklist are in [Autodesk source setup](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/source-autodesk/README.md) and [the session service guide](https://github.com/LTplus-AG/ifc-lite/blob/main/apps/autodesk-service/README.md).

## OCI Registry

Turn on **OCI Registry** in **Settings → Feature Flags** to add OCI file stores
in Cloud storage and open registry links. The choice is saved in this browser.
For a local pull, edit and publish walkthrough, see the [registry guide](local-registry.md).

### Open and save a version from a file store

#### Subsoil setup

1. Sign in to [Subsoil](https://cde.subsoil.dev/) and open **My workspace → Workspace apps**. Enter `www.ifclite.com`, select **Find apps**, and enable **IFC Lite**. Copy the client ID and repository from **App configuration**.
2. Open [IFC Lite](https://www.ifclite.com/) and turn on **OCI Registry** in **Settings → Feature Flags**. For a self-hosted viewer, discover and enable the app using its public HTTPS domain, then configure IFC Lite at that same origin.
3. In IFC Lite, open **File → Cloud storage → Add file store**. Enter the registry address `https://registry.subsoil.dev`, authorization issuer `https://auth.subsoil.dev/realms/subsoil`, and client ID from Subsoil. Choose **Save file store**. You can add and edit connections in this browser at runtime.
4. Load an IFC, enter the repository from Subsoil in **Folder**, and **Push to…** a new tag such as `model-v1`. Sign in when prompted.
5. In Subsoil, open that version with **Open with… → Edit with IFC Lite**. Edit the model, then **Push to…** the same repository with a fresh tag such as `model-v2`.
6. **Open saved version** reopens the exact published digest. In the same folder, **Browse versions** lists tagged IFC packages so you can open either version. Subsoil also lists both versions in **My workspace**.

Subsoil reads the viewer's discovery document at `/.well-known/appspecific/dev.subsoil.handoff.json`. IFC Lite advertises **View** and **Edit** for whole `application/vnd.ifc-lite.ifc.v1` packages and **View** for individual IFC files labeled `application/x-step` or `model/step`. [Subsoil domain discovery](https://github.com/zahmadsaleem/subsoil/blob/main/docs/DEVELOPMENT.md#connect-your-own-app)

If the registry does not acknowledge a manifest publish, select **Retry confirmation** in **Cloud storage**. IFC Lite checks whether the version tag points to the exact manifest from the previous upload. The check sends no model data. A matching digest reveals **Open saved version**. Later edits need a new save under a fresh tag.

#### OCI connections

Start with a repository from the handoff, workspace configuration, or **Folder**. **Browse versions** uses `@ifc-lite/oci` to follow tag pages and check manifest digests. It shows tags with supported IFC packages. Untagged manifests can still be opened when you have their digest. The existing registry browser can discover repository names on servers that expose the optional Distribution catalog and grant you access. [OCI tag listing](https://github.com/opencontainers/distribution-spec/blob/main/spec.md#listing-tags) · [Distribution catalog](https://distribution.github.io/distribution/spec/api/#listing-repositories)

Publishing uploads the IFC and puts its OCI manifest under the tag you choose. Use a fresh tag per version and configure server-side tag immutability if the repository requires it. The saved locator uses the manifest digest. [OCI manifest push](https://github.com/opencontainers/distribution-spec/blob/main/spec.md#pushing-manifests)

A handoff is an unpadded base64url encoding of UTF-8 JSON in `/open-artifact#handoff=<encoded>`.

```json
{
  "protocol": "oci-handoff/1",
  "source": {
    "registry": "https://registry.example.org",
    "repository": "project/model",
    "digest": "sha256:32982f1d25a7c6d12f627c1fbc5d3d09df56514c3a24de7647bcc6808d6be214"
  },
  "intent": "edit"
}
```

Save the source registry in **Cloud storage** before opening a handoff. Before opening a handoff in the current tab, export or publish any unpublished edits. You can also open the handoff in a separate tab to keep your current session. A handoff opens with or without a `destination`. It can suggest a `registry` and `repository` for publishing, even if the destination registry has yet to be saved. To publish, add the suggested store or select another configured store in **Cloud storage**. For a whole package, the viewer verifies the manifest and its single `application/x-step` layer. A file-level **View** handoff adds a zero-based `?layer=N` before the fragment. The viewer uses that index in the digest-pinned manifest, verifies the selected blob, and checks its STEP header for a supported IFC schema. It signs in with Authorization Code and PKCE S256, using repository pull access to open or browse and a separate pull and push grant to publish. For providers using RFC 8693, enter the endpoint, authorization resource, and scopes under **Token exchange (optional)**. [OAuth token exchange](https://www.rfc-editor.org/rfc/rfc8693.html)

For a custom hosted setup, register both callback paths at the viewer's exact origin and allow that origin at the issuer and registry endpoints. Expose `Link` for tag pagination and `Location` and `Docker-Content-Digest` for OCI transfers. The callback requires a matching `iss` when the provider advertises RFC 9207 support or the browser has saved file stores from multiple issuers.

## Saving back to a source

For a loaded IFC file from a writable source, use **Save to source** on its model row, or open **Sources → Save loaded IFC models**. Sources without write-back support show no save action. The provider determines which destinations are available.

1. To update the original, check the displayed base revision. To save a copy, enter a new filename. For **A new file in another folder**, browse to a writable folder and choose **Use this folder**.
2. Review the destination, tick the confirmation box and choose **Confirm and save**. Changing the destination clears the confirmation. If the button stays disabled, check the folder selection and that the original model is still loaded.
3. Check the returned revision. If the dialog says the file was saved but the revision could not be verified, reload that file from the source before trying another upload.

The viewer sends the current edited model and binds new-version uploads to the revision that model loaded. A remote revision change or an existing destination name produces a conflict; choose another name or reload and reconcile your edits. The provider checks this just before it sends the bytes, and the check is not atomic with the write: a revision someone adds in the source while the upload runs is not detected. Uploads are never retried automatically. Your mutation history and edits made while an upload runs are kept. After a successful save with a verified revision, the model follows the returned file and the dialog displays its revision history. If the model was unloaded or replaced during upload, the remote result is shown without attaching its provenance to the replacement.

The provider contract (`@ifc-lite/plugin-api`) lets a provider declare `capabilities.writeBack` with the modes it supports and implement `uploadFile`:

- `new-version` adds a revision to an existing file.
- `new-file` creates a file with a new name, typically in the original's folder.
- `new-location` creates a file in a different folder.

A committed upload returns `ok: true` even if its revision could not be verified. In that case `revision` is `null`, so the host can show the completed save and avoid attaching an unverified revision to the model.

`uploadFile` never overwrites. When the file has changed since it was loaded (`stale-base`), or the name is taken (`name-exists`), it returns a conflict instead of writing, so the host can offer a new name or a reload. A destination the provider cannot write to at all comes back as `destination-refused` with a reason for the user, and a container a provider lists with `acceptsUploads: false` is never offered as a destination. Providers can also implement `canCreateFileIn(containerId)` to omit the same-folder option for a loaded file in a container that cannot accept new files. Providers that omit `writeBack` stay read-only. `@ifc-lite/source-fixture` implements it for tests, and the Dalux provider implements it on Dalux's upload API (see the `@ifc-lite/source-dalux` README for its limits, including that in the browser it needs the relay upload routes from [#9524](https://github.com/LTplus-AG/ifc-lite/pull/9524)). Dalux does not yet accept a file area's root as a destination; choose a folder inside it ([#11609](https://github.com/LTplus-AG/ifc-lite/issues/11609)). Live Dalux uploads still require an API identity permitted to upload to the selected folder; the viewer does not grant additional scopes or bypass provider/relay permission and audit rules.

### Dalux revision history

The Dalux Versions panel combines revisions pinned by coordination version sets
with the file’s current revision, including uploads not yet added to a set.
Multiple sets pinning the same revision produce one row naming those sets.
Historical rows sort by date, then numeric revision number for same-day ties.
Unknown dates stay blank, and raw user IDs are not shown as names.

The project sweep is cached for five minutes and reads fresh pins when rebuilt.
A failed or undecodable set produces an explicit incomplete-history error with a
short retry window. Projects with more than 250 version sets show an unavailable
history error rather than a potentially misleading subset.
