# @ifc-lite/plugin-api

Dependency-free type surface for ifc-lite file-source plugins (CDE integrations).
You normally don't install this yourself: use an existing `@ifc-lite/source-*`
package to connect a supported provider. Install `@ifc-lite/plugin-api` when
implementing a provider or its host.

Plugins implement `FileSourceProvider` and declare a `PluginManifest`. The host
(the ifc-lite viewer) loads providers, auto-generates settings UI from the
manifest's `preferences` array, and injects a sandboxed `PluginContext` at
runtime.

```bash
npm install @ifc-lite/plugin-api
```

See the [architecture docs](https://ifclite.dev/docs/) for the full design.

## The provider interface

A `FileSourceProvider` has a `manifest`, an `auth` object when
`manifest.auth` is `'interactive'`, and these methods:

- Required: `listProjects`, `listContainers`, `listFiles`, `download`.
- Optional: `uploadFile` (only when `capabilities.writeBack` lists
  `new-version`, `new-file` or `new-location`; it never overwrites bytes and
  resolves to `{ ok: false, conflict }` on a refused write), `listRevisions`,
  `watchRevisions`, `searchFiles`, `testConnection`.

`PluginContext` gives the provider `fetch` (authenticated calls to
`permissions.network` hosts), `fetchPublic` (pre-signed, credential-free URLs
on `permissions.publicNetwork` hosts; headers other than `Accept` and `Range`
are stripped and redirects are followed), `getPreference`, a namespaced
`storage` and a `log`.

Runtime exports besides the types: `PLUGIN_API_VERSION` (the host contract
version a manifest's `api` caret range is checked against),
`satisfiesCaretRange(hostVersion, range)`, `matchesGlob(name, pattern)`
(case-insensitive `*` and `?`, the shared `FileFilter` name rule) and
`readWithProgress` (below).

## Try a read-only provider with one IFC file

Save this example as `src/provider.ts`. It exposes a browser `File` under
**Local project → Models**. You can check registration, folder navigation
and downloads before connecting a remote service. Pass a revision ID that
changes when the bytes change, such as a content hash from your application.

```ts
import { matchesGlob, type FileSourceProvider } from '@ifc-lite/plugin-api';

export function localProvider(file: File, revision: string): FileSourceProvider {
  const project = { id: 'local', name: 'Local project' };
  const folder = { id: 'models', name: 'Models', hasChildren: false };
  const model = {
    id: 'model', name: file.name, containerId: folder.id,
    currentRevisionId: revision, sizeBytes: file.size,
  };

  return {
    manifest: {
      name: 'local-example', title: 'Local example', api: '^2.0.0',
      auth: 'preferences', preferences: [], permissions: { network: [] },
      contributes: { fileSources: ['./src/provider.ts'] },
      capabilities: {
        containerListing: 'direct-children', listFilesIsRecursive: false,
        revisionHistory: false, downloadHistoricalRevisions: false,
        changeDetection: false, search: false,
      },
    },
    async listProjects() {
      return { items: [project] };
    },
    async listContainers(_ctx, projectId, parentId) {
      const root = projectId === project.id && parentId === undefined;
      return { items: root ? [folder] : [] };
    },
    async listFiles(_ctx, projectId, containerId, filter) {
      const patterns = filter?.namePatterns;
      const matches = !patterns?.length || patterns.some(p => matchesGlob(file.name, p));
      const here = projectId === project.id && containerId === folder.id;
      return { items: here && matches ? [model] : [] };
    },
    async download(_ctx, ref, options) {
      if (ref.projectId !== project.id || ref.containerId !== folder.id ||
          ref.fileId !== model.id ||
          (ref.revisionId !== undefined && ref.revisionId !== revision)) {
        throw new Error('Unknown file or revision');
      }
      options?.signal?.throwIfAborted();
      options?.onProgress?.(0, file.size);
      const bytes = await file.arrayBuffer();
      options?.signal?.throwIfAborted();
      options?.onProgress?.(bytes.byteLength, bytes.byteLength);
      return bytes;
    },
  };
}
```

Each list fits on one page, so the result omits `cursor`. For a multi-page
source, return the next cursor and accept it in `options.cursor`. Keep the
file's own `containerId` when returning files from descendant folders. A
download receives the project, container and file IDs together. An omitted
`revisionId` requests the latest bytes.

## Registering your own provider in a viewer build

The viewer registers its built-in providers itself. A host application that
builds the viewer from source can add its own
`FileSourceProvider` implementations at build time, without patching viewer
source: point the build's entry at a file of your own that calls the viewer's
`mountViewer` (in `apps/viewer/src/bootstrap.tsx`, which is all the stock
`main.tsx` does) with `sourceProviders`.

<!-- docs-check: skip -->
```ts
// In your viewer entry, alongside bootstrap.tsx and provider.ts.
import { mountViewer } from './bootstrap';
import { localProvider } from './provider';

export function openViewer(file: File, revision: string) {
  return mountViewer(document.getElementById('root')!, {
    sourceProviders: [() => localProvider(file, revision)],
  });
}
```

Call `openViewer` once with a selected `.ifc` file and its revision ID.
In **Sources**, choose **Local example**, then **Local project** and
**Models**. The file should appear by name. If the folder is empty, check
the filename against the requested patterns. If registration fails, check
the displayed reason and compare `manifest.api` with `PLUGIN_API_VERSION`.
The API range describes the host contract, which is versioned independently
of the npm package.

Each entry is a factory. The viewer constructs and registers each one on its
own, after the built-ins, through the same `SourceHost.register()` path the
built-ins use:

- A manifest whose `api` does not satisfy `PLUGIN_API_VERSION`, a name that is
  already registered (a built-in's included), or an undeclared relay route is
  refused.
- A factory that throws is caught.
- A refused or failed provider is listed in the Sources panel as "failed to
  register" with the reason. It never stops the built-ins or any other
  provider from loading.
- A registered provider gets the same sandboxed `PluginContext` as a built-in:
  https-only fetch to its declared `permissions.network` domains, no ambient
  credentials, no redirects, bounded retries, and storage namespaced by
  `manifest.name`.

This is build-time composition only. The viewer loads no provider code at
runtime, and `.iflx` extensions get no new capabilities from it.

## Reporting download progress

The host draws a per-file progress ring from `DownloadOptions.onProgress`.
`readWithProgress` does the streaming for you: it reads a successful
`Response` body, reports `(received, total)` about ten times a second, starts
at `(0, total)` and ends at `(byteLength, byteLength)`. The total is the
response's usable `Content-Length` (ignored for compressed responses),
else the fallback you pass (the file's listed
size), else `undefined`, which the host shows as a spinner.

```ts
import { readWithProgress } from '@ifc-lite/plugin-api';
import type { DownloadOptions, PluginContext } from '@ifc-lite/plugin-api';

async function downloadBytes(
  ctx: PluginContext,
  url: string,
  sizeBytes: number | undefined,
  options?: DownloadOptions,
): Promise<ArrayBuffer> {
  const response = await ctx.fetch(url, { signal: options?.signal });
  if (!response.ok) throw new Error(`download failed: ${response.status}`);
  return readWithProgress(response, options?.onProgress, sizeBytes);
}
```

The `@ifc-lite/source-fixture` conformance suite checks that progress only
increases and that its last call reports every byte returned.

Providers may report `SourceFile.kind`, an `artifactName` distinct from the resource name, and an `unavailableReason` for resources that cannot be imported. Unavailable rows stay visible with an explanation and cannot be selected. `ProviderCapabilities.sourceNamePatterns` customizes the catalog filter; an empty list shows every resource, including generated models without an IFC filename.

`DownloadOptions.onPhase('preparing')` reports preparation before bytes exist; use `onProgress` only for actual download bytes. Interactive providers may implement `SourceAuth.cancelSignIn` to invalidate a pending login. Hosts must guard late authentication and download results so cancelled operations cannot publish a new identity or enter the loader.
