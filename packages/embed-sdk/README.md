# @ifc-lite/embed-sdk

A lightweight SDK for embedding the ifc-lite 3D viewer in any web page. `IFCLiteEmbed.create` mounts an iframe pointed at the hosted embed viewer and gives you a promise-based API for controlling it over postMessage: load models, select and isolate entities, colorize, move the camera, cut sections, and subscribe to viewer events. Works in dashboards and BI tools that allow custom iframes.

## Install

```bash
npm install @ifc-lite/embed-sdk
```

## Which viewer package?

| Package | Job |
|---|---|
| [`@ifc-lite/embed-sdk`](https://www.npmjs.com/package/@ifc-lite/embed-sdk) | Drop a small read-only 3D view into a web page via iframe |
| [`@ifc-lite/host-protocol`](https://www.npmjs.com/package/@ifc-lite/host-protocol) | Integrate the full viewer with a host window or panel |
| [`@ifc-lite/renderer`](https://www.npmjs.com/package/@ifc-lite/renderer) | Build your own WebGPU 3D viewer canvas |
| [`@ifc-lite/viewer-core`](https://www.npmjs.com/package/@ifc-lite/viewer-core) | Open a local interactive viewer from the command line (`ifc-lite view`) or a Node script |

## Load an IFC file and inspect a selection

Give the iframe a container with a height. Add these elements before your
browser module runs.

```html
<input id="model" type="file" accept=".ifc" disabled>
<div id="viewer" style="height: 60vh"></div>
```

`create()` resolves when the iframe finishes its handshake. A model supplied
through `modelUrl` can still be loading then. This example starts empty and
awaits the load itself, so it can use the returned statistics immediately.

```ts
import { IFCLiteEmbed } from '@ifc-lite/embed-sdk';

const picker = document.querySelector<HTMLInputElement>('#model')!;
const viewer = await IFCLiteEmbed.create({ container: '#viewer', theme: 'dark' });
const unsubscribe = viewer.on('entity-selected', ({ id, ifcType }) => {
  console.log('Selected', id, ifcType);
});

picker.onchange = async () => {
  const file = picker.files?.[0];
  if (!file) return;
  picker.disabled = true;
  try {
    const stats = await viewer.loadModelBuffer(await file.arrayBuffer());
    console.log(stats.entities, 'entities', stats.triangles, 'triangles');
  } catch (error) {
    console.error('Could not load the IFC file', error);
  } finally {
    picker.value = '';
    picker.disabled = false;
  }
};
picker.disabled = false;

// Call when removing this viewer from your application.
function disposeViewer() {
  picker.onchange = null;
  unsubscribe();
  viewer.destroy();
}
```

Choose a file and click a visible element. The console should show the model
counts followed by the selected numeric ID and, when available, its IFC type.
Use that ID with `viewer.select([id])`. For an IFC `GlobalId` string, use
`viewer.selectByGuid([guid])` and check the returned `resolved` array.

- The iframe receives ownership of the buffer. To retry, read the file again.
  The hosted viewer rejects buffers larger than 500 MiB.
- For a URL the iframe can fetch, use `await viewer.loadModel(url)` in place
  of the buffer call. Both calls replace the scene. Use `addModel` to keep
  the current model and add another.
- If the handshake times out, check that the embed page can load and call
  `create()` again. The SDK removes the timed-out iframe. The `timeout`
  option only controls the handshake. Commands have a separate 30-second
  response timeout.

## Features

- One-call setup: `IFCLiteEmbed.create({ container, modelUrl, theme, controls, view, camera, ... })`. Other options: `autoLoad`, `bg`, `hideAxis`, `hideScale`, `hideTypes`, `select`, `isolate`, `origin` (the hosted embed viewer, production by default), `token` and `timeout` (handshake timeout, default 15000 ms)
- Model loading: `loadModel(url)`, `loadModelBuffer(buffer)` (zero-copy transfer), federation via `addModel` / `removeModel`
- Selection and visibility: `select`, `selectByGuid`, `clearSelection`, `isolate`, `hide`, `show`, `showAll`
- Appearance: `setColors`, `resetColors`, `setTheme`, `setTypeVisibility` (every flag in `TypeVisibilityFlags`). `hideTypes` wins over these where they overlap. Toggle state persists in `localStorage` on the embed's own origin, and one deployment serves every host, so it carries between embed instances and between unrelated hosts in the same browser profile. Send `setTypeVisibility` on load if you need a deterministic starting state.
- Camera and sections: `fitToView`, `setCamera`, `setView`, `setSection`
- Data out: `getProperties(id)`, `getModelInfo()`. `getScreenshot()` exists, but the hosted embed viewer answers it with `NOT_IMPLEMENTED`, so it currently always rejects
- Events: `ready`, `model-loading`, `model-loaded`, `model-error`, `entity-selected`, `entity-deselected`, `entity-hovered`, `camera-changed`, `section-changed` via `on(event, cb)`, which returns an unsubscribe function
- Teardown: `destroy()` removes the iframe and listeners and rejects pending requests
- Strict origin checks on every message; auth tokens are sent via postMessage, not the URL

Protocol types are shared with the viewer through `@ifc-lite/embed-protocol`.

## Links

- Docs: https://ifclite.dev/docs/
- Source: https://github.com/LTplus-AG/ifc-lite

## License

MPL-2.0
