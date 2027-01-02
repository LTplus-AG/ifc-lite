# Browser Requirements

## WebGPU Support

The 3D viewer checks for WebGPU before it lets you open a model. Wait for
**Checking WebGPU...** to finish. In the standalone viewer, choose **Open model file**
or, on a first visit, **Explore sample building**. Once the sample opens,
click a wall to inspect its properties. Press `Z` in the viewport to fit the
model if you lose sight of it. Press `?` to open or close the shortcut list.

### Supported Browsers

The viewer lists Chrome, Edge, Firefox and Safari. If you see
**WebGPU Not Available**, choose **Check Browser Support** to look up your
browser version.
Even a supported browser needs access to a GPU adapter in the current session.

### When opening a model is disabled

Choose **Show Troubleshooting** in the banner. Follow the row that matches the
message, then reload the viewer and check whether **Open model file** is enabled.

| Message | What to try |
| --- | --- |
| This page is not a secure context | Open the viewer over HTTPS. For local development, use `http://localhost` on the machine serving the page. A plain HTTP address on your LAN can cause this even on a computer with a working GPU. |
| WebGPU API not available in this browser | Open the same URL directly in an up-to-date browser outside the embedded window. On a managed device, check whether your organization allows WebGPU. |
| No compatible GPU adapter found | Check hardware acceleration and the graphics driver. If you are in a remote session or a virtual machine, try the same URL directly on the host computer. |

If the sample opens but your file fails, check the file's load error. If you
only need to query or validate a file, the [CLI Toolkit](cli.md) and
[MCP for AI Agents](mcp.md) work without a 3D viewport.

### Checking WebGPU Support

For an app that embeds the viewer, check for an adapter before mounting the
viewport. A successful check still leaves device creation to the renderer.

```typescript
async function checkWebGPU(): Promise<boolean> {
  if (!navigator.gpu) return false;
  try {
    return (await navigator.gpu.requestAdapter()) !== null;
  } catch (error) {
    console.warn('WebGPU adapter request failed', error);
    return false;
  }
}
```

## WebGPU Detection Flow

```mermaid
flowchart TD
    Start([Start]) --> CheckAPI{navigator.gpu<br/>exists?}
    CheckAPI -->|No| Fallback[Show WebGPU troubleshooting]
    CheckAPI -->|Yes| RequestAdapter[Request Adapter]
    RequestAdapter --> AdapterFound{Adapter<br/>found?}
    AdapterFound -->|No| Fallback
    AdapterFound -->|Yes| RequestDevice[Request Device]
    RequestDevice --> DeviceReady{Device<br/>ready?}
    DeviceReady -->|No| DeviceError[Report renderer initialization failure]
    DeviceReady -->|Yes| Ready([WebGPU Ready])

    style Ready fill:#16a34a,stroke:#14532d,color:#fff
    style Fallback fill:#dc2626,stroke:#7f1d1d,color:#fff
```

## WebAssembly Support

The parser uses WASM for high-performance parsing.

### Required Features

| Feature | Purpose | Support |
|---------|---------|---------|
| WebAssembly | Core WASM runtime | All modern browsers |
| WASM SIMD | Vectorized operations | Chrome 91+, Firefox 89+, Safari 16.4+ |
| Streaming Compilation (optional) | Faster module loading; without it the bytes are fetched and compiled with `WebAssembly.compile` | All modern browsers |

### Checking WASM Support

```typescript
function checkWASM(): boolean {
  // Basic WASM support
  if (typeof WebAssembly === 'undefined') {
    return false;
  }

  // Check for streaming compilation
  if (!WebAssembly.instantiateStreaming) {
    console.warn('WASM streaming not supported, using fallback');
  }

  return true;
}
```

## JavaScript Requirements

IFClite requires ES2022+ features:

- `async`/`await`
- `for await...of`
- Private class fields
- `Object.hasOwn()`
- Top-level await (in modules)

## SharedArrayBuffer (Optional)

On devices with multiple cores, `@ifc-lite/geometry` can run its worker pool
with private copies of the source. Shared memory enables sharded scans and
out-of-core reads and avoids those copies. Hosts that require classic workers
can [provide a worker factory and WASM binary](geometry.md#workers-without-cross-origin-isolation).

!!! note "Cross-Origin Isolation"
    SharedArrayBuffer requires cross-origin isolation headers. The hosted
    viewer and its dev server send:
    ```
    Cross-Origin-Opener-Policy: same-origin
    Cross-Origin-Embedder-Policy: credentialless
    ```
    `Cross-Origin-Embedder-Policy: require-corp` also isolates the page, but
    then every cross-origin resource must opt in with CORS or CORP headers.

## Feature Detection Example

To check the graphics and parsing requirements together, run this example in a browser module.

```typescript
interface BrowserCapabilities {
  webgpu: boolean;
  wasm: boolean;
  simd: boolean;
  sharedArrayBuffer: boolean;
}

async function detectCapabilities(): Promise<BrowserCapabilities> {
  let webgpu = false;
  try {
    webgpu = Boolean(await navigator.gpu?.requestAdapter());
  } catch (error) {
    console.warn('WebGPU adapter request failed', error);
  }

  // WASM
  const wasm = typeof WebAssembly !== 'undefined';

  // SIMD (feature detection via compilation)
  let simd = false;
  try {
    // Try to compile a module with SIMD instructions
    const module = new WebAssembly.Module(
      new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])
    );
    simd = true;
  } catch {
    simd = false;
  }

  // SharedArrayBuffer
  const sharedArrayBuffer = typeof SharedArrayBuffer !== 'undefined';

  return { webgpu, wasm, simd, sharedArrayBuffer };
}

void detectCapabilities().then(caps => console.log(caps));
```

## Fallback Strategies

If you are building your own app, choose which viewer to load after checking
for an adapter. The hosted viewer requires WebGPU.

```mermaid
flowchart LR
    WASM["WASM Parser<br/>(all modern browsers)"]
    Check{WebGPU<br/>supported?}
    WASM --> Check
    Check -->|Yes| WebGPU["WebGPU Renderer<br/>@ifc-lite/renderer"]
    Check -->|No| WebGL["Three.js / Babylon.js<br/>(WebGL) template"]

    style WebGPU fill:#16a34a,stroke:#14532d,color:#fff
    style WebGL fill:#f59e0b,stroke:#7c2d12,color:#fff
```

### WebGL Fallback

`@ifc-lite/renderer` is WebGPU-only, so it has no built-in WebGL renderer. For
browsers without WebGPU, scaffold a WebGL viewer with the `threejs` or
`babylonjs` template. Those render with WebGL and work in all modern browsers:

```bash
# WebGL viewer (Three.js)
npx create-ifc-lite my-viewer --template threejs

# WebGL viewer (Babylon.js)
npx create-ifc-lite my-viewer --template babylonjs
```

See the [Three.js](../tutorials/threejs-integration.md) and
[Babylon.js](../tutorials/babylonjs-integration.md) integration guides.

## Mobile Support

Open the viewer directly in the device's browser and try the sample building
before loading a large file. If a link opens inside another app, copy it into
the browser and repeat the check there.

!!! tip "Mobile Performance"
    For mobile devices, keep parsing columnar and stream geometry in batches:
    ```typescript
    import { GeometryProcessor } from '@ifc-lite/geometry';
    import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

    // Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors
    const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

    const geometry = new GeometryProcessor({ enableInstancing: false }); // repeated parts arrive as ordinary meshes
    await geometry.init();

    const store = await parser.parseColumnar(buffer);
    for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
      if (event.type !== 'batch') continue;
      // Without type geometry: shapes of IFC type objects that have no place in the building
      renderer.addMeshes(event.meshes.filter(
        (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
      ));
    }
    ```
    With this filter, a file that holds only types (a type library) draws nothing. The
    [streaming example](geometry.md#streaming-example) explains what to do for such a file.

## Next Steps

- [Installation](installation.md) - Install IFClite
- [Quick Start](quickstart.md) - Get started quickly
