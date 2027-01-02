# @ifc-lite/bcf-api

REST client for [buildingSMART BCF API](https://github.com/buildingSMART/BCF-API) (OpenCDE) servers. Connects to a BCF server, authenticates via OAuth2, and pulls projects, topics, comments and viewpoints into the [`@ifc-lite/bcf`](https://www.npmjs.com/package/@ifc-lite/bcf) in-memory model — so server-hosted topics flow through the same code paths as imported `.bcf` (or `.bcfzip`) files.

Works in the browser and in Node (uses the global `fetch`; injectable for tests). Speaks BCF API 3.0 and 2.1, negotiated per server.

## Install

```bash
npm install @ifc-lite/bcf-api @ifc-lite/bcf
```

## Sign in and pull a project

```ts
import {
  BcfApiClient,
  discoverBcfService,
  requestPasswordToken,
  fetchProjectAsBCF,
} from '@ifc-lite/bcf-api';

// Normalizes the address, negotiates the BCF API version and fetches `/auth`.
// Vendors tell users to enter the bare space or instance URL (BIMcollab:
// https://myspace.bimcollab.com) while serving the API under a path, so a
// pathless address also gets tried at `/bcf`; `baseUrl` below is whichever
// one answered.
const { baseUrl, version, authInfo } = await discoverBcfService({
  baseUrl: 'https://example.com/bcf',
});

// Then use the OAuth2 password grant against the discovered token endpoint
const token = await requestPasswordToken({
  tokenUrl: authInfo.oauth2_token_url!,
  username: 'you@example.com',
  password: '...',
});

const client = new BcfApiClient({
  baseUrl,
  version,
  getAccessToken: () => token.access_token,
});

const projects = await client.getProjects();
const { project, warnings } = await fetchProjectAsBCF(client, projects[0].project_id);
// `project` is an @ifc-lite/bcf BCFProject: topics, comments, viewpoints
// (cameras, selection, coloring, visibility) and snapshots as data URLs.
```

`fetchProjectAsBCF` pages the topics collection (`$top`/`$skip`), fetches each topic's comments and viewpoints concurrently, resolves viewpoint components (inline or via the `/selection`, `/coloring`, `/visibility` subresources), and downloads snapshots. Non-authentication per-item failures (one topic's details, a components resource, a snapshot) degrade to entries in `warnings`; authentication failures (401) and an unreachable topics collection reject the whole pull.

## BCF API 3.0 and 2.1

`discoverBcfService` picks the version per server and returns it as `version`; pass it to every `BcfApiClient` for that server. `negotiateBcfVersion({ baseUrl })` does the same on its own, for callers that resolve the base URL some other way. It reads the server's `{base}/versions` and the Foundation API's `/foundation/versions` (beside a trailing `/bcf`, else at the origin), and picks 3.0 when either lists it for this base and that Foundation listing names the Foundation API itself, since 3.0 signs in through it. With a given `version: '3.0'`, a pathless address resolves to `/bcf`, because the Foundation `/auth` answers alike for every candidate. A server that lists neither version, or nothing at all, gets 2.1. Both listings are public, so negotiation sends no credentials.

Every client method has the same signature on both versions. What differs on 3.0:

- `getAuthInfo` and `getCurrentUser` read the Foundation API (`/foundation/{version}/auth`, `/current-user`) instead of `/bcf/2.1/...`. The Foundation version comes from `/foundation/versions` (beside a trailing `/bcf`, then at the origin) and falls back to `1.0`. A relocated Foundation `api_base_url` is followed on the same origin, or over https to another one.
- `getExtensions` returns 3.0's `users` under 2.1's `user_id_type` as well, and the reverse on 2.1, so callers read either name.
- Topics carry `server_assigned_id` (mapped to `BCFTopic.serverAssignedId`); comments carry no `reply_to_comment_guid`.

Not covered on either version: 3.0's `files_information`, topic files, documents, document references, related topics and events services, and viewpoint bitmaps. The client never called the 2.1 equivalents either. Topic and comment creates send no `guid`, so the server assigns one; 3.0 would also accept a proposed one, which this client does not send. Viewpoint creates do send one: `viewpointToApi` writes the viewpoint's own `guid`, so a comment's `viewpoint_guid` can point at it. BCF API 3.0 defines that field and answers 409 when the GUID is taken. 2.1's viewpoint POST does not define it, so a 2.1 server may assign its own; the created viewpoint in the response carries the GUID to use.

### Servers that ignore `$skip`

Some servers (buildagil's openCDE API, for one) ignore `$skip` and answer every page with the first one; the default `'skip'` paging then stops after that page, so a large project comes back truncated to its first page without an error. For such servers that do honour `$filter` and `$orderby` on `modified_date`, opt into keyset paging:

```ts
import { BcfApiClient, fetchProjectAsBCF } from '@ifc-lite/bcf-api';

const client = new BcfApiClient({
  baseUrl: 'https://openapi.buildagil.com/1.0',
  getAccessToken: () => 'your-access-token',
});
const { project, warnings } = await fetchProjectAsBCF(client, 'my-project-id', {
  topicPaging: 'modified-date',
  filter: "topic_status eq 'Open'", // optional; ANDed with the paging boundary
});
```

`topicPaging: 'modified-date'` requests `$orderby=modified_date asc` and, from the second page on, `$filter=modified_date ge <last modified_date seen>` (as `(<filter>) and modified_date ge <ts>` when you pass `filter`). The boundary is inclusive because timestamps are often second-precision; topics returned again are deduped by guid. It stops with a warning rather than looping when a full page brings nothing new (more topics share one timestamp than fit `pageSize`, so raise `pageSize`) or when the last topic of a full page has no ISO 8601 `modified_date` to continue from. `orderby` cannot be honoured in this mode and is rejected with a `RangeError`. `maxTopics`, its truncation warning and `onProgress` behave as with `'skip'`.

## Direct endpoint access

```ts
import { BcfApiClient } from '@ifc-lite/bcf-api';

const client = new BcfApiClient({
  baseUrl: 'https://example.com/bcf/2.1',
  getAccessToken: () => 'your-access-token',
});
const projectId = 'my-project-guid';
const topicGuid = 'my-topic-guid';
const viewpointGuid = 'my-viewpoint-guid';

await client.getVersions();
await client.getCurrentUser();
await client.getExtensions(projectId);
await client.getTopics(projectId, { filter: "topic_status eq 'Open'", top: 50 });
await client.getComments(projectId, topicGuid);
await client.getViewpoint(projectId, topicGuid, viewpointGuid);
await client.getViewpointSnapshot(projectId, topicGuid, viewpointGuid); // Blob
await client.createTopic(projectId, { title: 'Clash at grid 3/C' });
await client.createComment(projectId, topicGuid, { comment: 'Fixed in rev B' });
```

To push local work back, `topicToApiWrite(topic)` turns an `@ifc-lite/bcf` `BCFTopic` into the write body for `createTopic` / `updateTopic(projectId, topicGuid, body)` (server-owned fields such as guid, dates and authors are never sent), and `viewpointToApi(viewpoint)` builds the body for `createViewpoint(projectId, topicGuid, body)`. When the viewpoint has `components`, `visibility.default_visibility` is always written (as `true` if unset), because BCF API defaults it to `false` while BCF-XML defaults it to `true`; a viewpoint without `components` sends none.

Errors are `BcfApiError` (with `status`, `url` and `isAuthError`); token endpoint failures are `BcfAuthenticationError` (with the RFC 6749 `errorCode`). Refresh an expiring session with `refreshAccessToken({ tokenUrl, refreshToken })`.

## Other auth flows

Not every server offers the password grant — each advertises its flows in `/auth`'s `supported_oauth2_flows`. For servers that support the authorization-code flow, `exchangeAuthorizationCode({ tokenUrl, code, redirectUri, codeVerifier?, clientId?, clientSecret? })` completes a sign-in whose authorization step you drive yourself (PKCE supported), and `registerBcfClient({ registrationUrl, clientName, redirectUrl? })` mints a client on servers that advertise dynamic client registration. `requestClientCredentialsToken({ tokenUrl, clientId, clientSecret })` covers servers with OAuth application credentials (e.g. OpenProject), and a token obtained elsewhere plugs straight into `getAccessToken`.

## License

MPL-2.0
