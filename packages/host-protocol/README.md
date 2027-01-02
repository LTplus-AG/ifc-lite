# @ifc-lite/host-protocol

The versioned contract between the ifc-lite viewer and the app that hosts it:
a page that embeds the viewer in a frame or opens it in a window, or a panel
the viewer loads. It holds the message types, the JSON Schemas, the protocol
versions and capabilities, `connectViewer()` for host and panel code, a
`fakeViewer()` for contract tests, and recorded message sequences both sides
replay. It has no dependencies.

```bash
npm install @ifc-lite/host-protocol
```

## Which viewer package?

| Package | Job |
|---|---|
| [`@ifc-lite/embed-sdk`](https://www.npmjs.com/package/@ifc-lite/embed-sdk) | Drop a small read-only 3D view into a web page via iframe |
| [`@ifc-lite/host-protocol`](https://www.npmjs.com/package/@ifc-lite/host-protocol) | Integrate the full viewer with a host window or panel |
| [`@ifc-lite/renderer`](https://www.npmjs.com/package/@ifc-lite/renderer) | Build your own WebGPU 3D viewer canvas |
| [`@ifc-lite/viewer-core`](https://www.npmjs.com/package/@ifc-lite/viewer-core) | Open a local interactive viewer from the command line (`ifc-lite view`) or a Node script |

The viewer only talks to a host its runtime configuration names with
`host.origin` (see the deployment configuration guide). Nothing in the
protocol carries credentials: a panel that needs to call its own API
authenticates itself, for example with its own same-site session.

This is not the protocol of the embed viewer. `@ifc-lite/embed-protocol` is
the iframe API between `@ifc-lite/embed-sdk` and the lightweight embed viewer
(`apps/viewer-embed`, messages marked `source: 'ifc-lite-embed'`). It has its
own version (`1.0`), and the two version numbers are unrelated. This package
is the contract of the full viewer (`apps/viewer`, messages addressed to
`target: 'ifc-lite-viewer'`). Neither viewer answers the other's messages.

## Connecting from the embedding page

```ts
import { connectViewer, HostProtocolError } from '@ifc-lite/host-protocol';

const frame = document.querySelector('iframe')!;
try {
  const viewer = await connectViewer({ viewer: frame.contentWindow!, origin: 'https://viewer.example' });

  viewer.on('view-saved', (event) => {
    if (event.ok) console.log('store this view', event.view);
  });
  viewer.on('clash-decision', (decision) => console.log(decision.legacyKey, decision.review.status));

  if (viewer.has('view.capture')) {
    const view = await viewer.request('capture-view');
    console.log(view.camera.position);
  }
  window.addEventListener('pagehide', () => viewer.close());
  // Or pass `signal` (an AbortSignal): aborting stops the handshake, or closes the connection once made.
} catch (error) {
  if (error instanceof HostProtocolError && error.code === 'unsupported-major') {
    console.warn('this viewer speaks another protocol major');
  }
}
```

`connectViewer` sends the hello at once, again whenever the viewer posts
`ready`, and every `retryMs` (500 ms) until it is answered or `timeoutMs`
(10 s) passes, because the viewer starts listening only once its
configuration has loaded. It posts to exactly `origin` and reads only that
origin. Events that arrive before you register a listener are handed to the
first listener of their type (at most 32 per type).

A panel the viewer loads in a frame passes `role: 'panel'` and waits for the
viewer's offer instead. (The viewer side of panel frames ships with host
panels in a later release; `fakeViewer().offer()` lets a panel test against
the contract now.)

```ts
import { connectViewer } from '@ifc-lite/host-protocol';

const viewer = await connectViewer({ role: 'panel', origin: 'https://viewer.example', viewer: window.parent, wants: ['clash.decisions'] });
viewer.on('clash-decision', (decision) => console.log(decision.attribution));
```

## Versions and compatibility

- **Same major required.** The handshake refuses a peer of another major
  (`hello-refused`, `unsupported-major`) and nothing else is exchanged.
- **Capabilities, not version checks.** A minor release only adds: an
  optional field, a message type or a capability. Enable a feature only when
  `viewer.has(capability)`; never compare minors. The viewer drops fields it
  does not know and answers a request type it does not know with an error
  reply.
- **Major:** any removal, or a change of meaning or shape. The viewer keeps
  serving the previous major for at least three months or twelve weekly
  releases, whichever is longer, and the package major follows the protocol
  major.
- **Version 1** is the window-message transport without a handshake that
  the first host bridge shipped. It is unchanged and deprecated: the viewer
  still serves it (and logs a console warning the first time a version 1
  request arrives). New hosts use version 2.

| Capability | Requests | Events |
|---|---|---|
| `view.apply` | `apply-view` | `start-view` |
| `view.capture` | `capture-view` | |
| `view.saved` | | `view-saved` |
| `clash.run` | | `clash-run` |
| `clash.decisions` | `apply-clash-decisions` | `clash-decision` |
| `connection.resume` | | (numbers the events; see below) |

## The handshake (version 2)

1. The host creates a `MessageChannel` and posts
   `{ target: 'ifc-lite-viewer', type: 'hello', protocol: { major, minor }, wants?, connectionId? }`
   to the viewer window at exactly the viewer's origin, transferring one port.
2. The viewer reads it only from its embedding window (the parent frame, else
   the opener) at exactly its configured `host.origin`. Anything else is
   ignored without an answer.
3. On that port the viewer answers
   `{ type: 'hello', protocol, capabilities, clashRuns }`, or
   `{ type: 'hello-refused', reason, protocol }` and closes the port. Reasons:
   `unsupported-major`, `malformed-hello`, and `already-connected` (below).
   There is one connection per endpoint, and a new hello **replaces** the open
   one: the old port gets `bye` and is closed. A host page that reloads must
   be able to reach the viewer again, and not every browser fires a port's
   `close` event, so the viewer cannot tell a dead connection from a live one.
   Only a hello that repeats the open connection's `connectionId` is refused
   as `already-connected`: `connectViewer()` sends one `connectionId` with all
   its retries, so they never replace the connection they made.
4. After that, everything goes over the port: requests `{ type, id, payload? }`,
   replies `{ type: 'reply', id, ok, result | error }` (exactly one per
   request), events `{ type, payload }`, and `{ type: 'bye' }` from either
   side before it closes. The viewer also ends the connection when the
   host's port closes.

While a connection is open, the viewer sends the events the host wants on
the port instead of the window; an event the host did not ask for still goes
out as a version 1 window message, so mixing both loses nothing. Events sent
before the first connection opened (at most 32) are handed to it right after
its hello. They also went out as window messages, so **a host that listens to
both version 1 window messages and a connection sees those early events
twice**; deduplicate, or listen to one. After a connection ends, events go
only to the window until the next one opens.

A panel gets the mirror image: the viewer posts
`{ source: 'ifc-lite-viewer', type: 'hello', protocol, capabilities, clashRuns }`
with a port to the frame at exactly the frame's origin, and the panel answers
on the port with `{ type: 'hello', protocol, wants? }`.

## Resuming after the host page reloads

Not every browser fires a port's `close` event, so the viewer cannot tell that
a host page is gone until the reloaded page's hello replaces the connection.
An event posted in that gap went to the dead port. With `connection.resume`
(protocol 2.1) nothing is lost:

```ts
import { connectViewer } from '@ifc-lite/host-protocol';

const frame = document.querySelector('iframe')!;
const viewer = await connectViewer({
  viewer: frame.contentWindow!,
  origin: 'https://viewer.example',
  resumeFrom: JSON.parse(sessionStorage.getItem('viewer-resume') ?? 'null'),
});
window.addEventListener('pagehide', () => {
  sessionStorage.setItem('viewer-resume', JSON.stringify(viewer.resumePoint));
});
```

`connectViewer` asks for numbered events (`resume: true` in its hello; with
`resumeFrom`, the point the previous page reached). The viewer answers with its
`stream` and its head (`seq`, the number of the last event it posted so far,
where a new connection starts), and gives every event on the port a `seq`. A
page that reloads before it read any event resumes from that head, so it never
gets events from before its own connection. It keeps the last
64 events it posted; a hello that names a point of the same stream gets the
newer ones again, each once and with its own number, right after the viewer's
hello, filtered by the new connection's `wants`. A point of another stream (the
viewer itself was reloaded) gets nothing. The connection drops an event at or
before the last number it read, and keeps `resumePoint` current. A host that
does not ask sees neither `stream` nor `seq`, so a 2.0 host is unchanged.

## Schemas

`@ifc-lite/host-protocol/schema` returns the JSON Schemas (draft 2020-12),
one per version and direction: `getV1ViewerSchema()`, `getV1HostSchema()`,
`getV2ViewerSchema()`, `getV2HostSchema()`, or all four from
`getHostProtocolSchemas()`. They are built on the first call, so a bundle
that only imports types or constants carries none of them. The same
documents are published as `schemas/*.json`. Inbound schemas describe what the viewer accepts (it
ignores unknown members); the clash run document is checked only for the
members every reader relies on, since `@ifc-lite/clash` publishes its full
schema.

## Contract tests

```ts
import { connectViewer } from '@ifc-lite/host-protocol';
import { fakeViewer } from '@ifc-lite/host-protocol/testing';

const fake = fakeViewer({ handlers: { 'apply-clash-decisions': (list) => ({ written: list.length }) } });
const viewer = await connectViewer({ viewer: fake.window, origin: fake.origin });
await viewer.request('apply-clash-decisions', []);
fake.emit('start-view', { state: 'dropped' });
viewer.close(); // otherwise the open message port keeps a Node test process running
```

`fakeViewer` judges hellos and reads requests with the same functions the
viewer uses (`judgeHello`, `readRequest`), so it refuses what the viewer
refuses with the same words. `transcripts/*.json` are recorded message
sequences; the viewer's tests replay them against its real bridge, and
`mismatch(expected, actual)` from `/testing` compares a message with a
recorded one (`"<any>"`, `"<string>"` and `"<number>"` match any such value).
