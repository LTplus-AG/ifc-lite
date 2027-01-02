# Installation

This guide covers all installation options for IFClite.

## Quick Start with create-ifc-lite

The fastest way to get started is using the `create-ifc-lite` CLI:

=== "Basic Parser Project"

    ```bash
    npx create-ifc-lite my-app
    cd my-app
    npm ci
    npm run parse sample.ifc
    ```

=== "React Viewer"

    ```bash
    npx create-ifc-lite my-viewer --template react
    cd my-viewer
    npm ci
    npm run dev
    ```

=== "Three.js Viewer"

    ```bash
    npx create-ifc-lite my-viewer --template threejs
    cd my-viewer
    npm ci
    npm run dev
    ```

=== "Babylon.js Viewer"

    ```bash
    npx create-ifc-lite my-viewer --template babylonjs
    cd my-viewer
    npm ci
    npm run dev
    ```

=== "Server Backend (Docker)"

    ```bash
    npx create-ifc-lite my-backend --template server
    cd my-backend
    npm ci
    npm run server:start
    npm run example sample.ifc
    ```

=== "Server Backend (Native)"

    ```bash
    npx create-ifc-lite my-backend --template server-native
    cd my-backend
    npm ci
    npm run server:start
    ```

### Available Templates

| Template | Description | Use Case |
|----------|-------------|----------|
| `basic` (default) | Minimal TypeScript parser project | CLI tools, data extraction |
| `threejs` | Three.js viewer (WebGL) | Three.js / react-three-fiber apps |
| `babylonjs` | Babylon.js viewer (WebGL) | Babylon.js apps |
| `react` | React + Vite + WebGPU viewer | Full-featured web applications |
| `server` | Docker-based Rust server | Production deployments |
| `server-native` | Native binary server | Non-Docker environments |

## Package Manager Installation

### npm / pnpm / yarn

=== "pnpm"

    ```bash
    # Core parsing (client-side)
    pnpm add @ifc-lite/parser

    # With rendering
    pnpm add @ifc-lite/parser @ifc-lite/geometry @ifc-lite/renderer

    # Server client SDK (the last two are needed for parseParquet)
    pnpm add @ifc-lite/server-client parquet-wasm apache-arrow

    # IFC5 support
    pnpm add @ifc-lite/ifcx
    ```

=== "npm"

    ```bash
    # Core parsing (client-side)
    npm install @ifc-lite/parser

    # With rendering
    npm install @ifc-lite/parser @ifc-lite/geometry @ifc-lite/renderer

    # Server client SDK (the last two are needed for parseParquet)
    npm install @ifc-lite/server-client parquet-wasm apache-arrow

    # IFC5 support
    npm install @ifc-lite/ifcx
    ```

=== "yarn"

    ```bash
    # Core parsing (client-side)
    yarn add @ifc-lite/parser

    # With rendering
    yarn add @ifc-lite/parser @ifc-lite/geometry @ifc-lite/renderer

    # Server client SDK (the last two are needed for parseParquet)
    yarn add @ifc-lite/server-client parquet-wasm apache-arrow

    # IFC5 support
    yarn add @ifc-lite/ifcx
    ```

The `ifc-lite` CLI (`@ifc-lite/cli`) needs Node.js 22 or later.

### Available Packages

IFClite is published as many small packages under the `@ifc-lite/*` scope; install only what you need. The most commonly used:

#### Core Packages

| Package | Description |
|---------|-------------|
| `@ifc-lite/parser` | IFC STEP parsing (IFC2X3 / IFC4 / IFC4X3), entity extraction, schema registry |
| `@ifc-lite/ifcx` | IFC5 (IFCX) JSON format parser |
| `@ifc-lite/geometry` | Geometry processing (WASM bridge) |
| `@ifc-lite/renderer` | WebGPU rendering pipeline |
| `@ifc-lite/data` | Columnar data structures |

#### Server Packages

| Package | Description |
|---------|-------------|
| `@ifc-lite/server-client` | Server SDK with caching and streaming |
| `@ifc-lite/server-bin` | Native server binary wrapper |

#### Additional Packages

| Package | Description |
|---------|-------------|
| `@ifc-lite/query` | Fluent query API |
| `@ifc-lite/cache` | Binary cache format (.ifc-lite) |
| `@ifc-lite/spatial` | Spatial indexing and culling |
| `@ifc-lite/export` | Export (glTF, IFC STEP, Parquet, CSV) |
| `@ifc-lite/cli` | `ifc-lite` terminal toolkit (see the [CLI guide](cli.md)) |
| `@ifc-lite/sdk` | High-level `bim` scripting SDK used by the CLI |
| `@ifc-lite/ids` | IDS validation |
| `@ifc-lite/bcf` | BCF collaboration files |
| `@ifc-lite/mutations` | Property/attribute editing |
| `@ifc-lite/clash` | Clash detection engine |
| `@ifc-lite/drawing-2d` | 2D drawing generation |

See the [TypeScript API Reference](../api/typescript.md) for the documented API surface.

## Server Installation

Pick one option:

- **Quick and local:** `npx @ifc-lite/server-bin`
- **Production:** Docker (`ghcr.io/ltplus-ag/ifc-lite-server`)
- **From source:** `cargo build --profile server-release -p ifc-lite-server`

### Option 1: Docker (Recommended for Production)

```bash
# Run the official container
docker run -p 3001:8080 ghcr.io/ltplus-ag/ifc-lite-server

# With persistent cache
docker run -p 3001:8080 -v ifc-cache:/app/cache ghcr.io/ltplus-ag/ifc-lite-server

# With environment configuration
docker run -p 3001:8080 \
  -e RUST_LOG=info \
  -e MAX_FILE_SIZE_MB=500 \
  -e WORKER_THREADS=8 \
  ghcr.io/ltplus-ag/ifc-lite-server
```

Without a tag, Docker runs `latest`, the newest release. Pin a version tag in production — see [Image tags](server.md#image-tags).

### Option 2: Native Binary

Quick and local: the native launcher downloads the binary on first use.

```bash
# Run directly without installing
npx @ifc-lite/server-bin

# Or install globally
npm install -g @ifc-lite/server-bin
ifc-lite-server
```

For environment variables (`PORT`, `RUST_LOG`, `MAX_FILE_SIZE_MB`, `WORKER_THREADS`, `CACHE_DIR`, `REQUEST_TIMEOUT_SECS`, `INITIAL_BATCH_SIZE`, `MAX_BATCH_SIZE`, `CACHE_MAX_AGE_DAYS`, `CORS_ORIGINS`, `IFC_SERVER_API_TOKEN`, memory/admission settings) and Docker Compose setup, see the [Server guide](server.md#environment-variables).

### Option 3: Build from Source

From the repository root (the server is a workspace member, so the binary lands in the root `target/` directory):

```bash
cargo build --profile server-release -p ifc-lite-server
./target/server-release/ifc-lite-server
```

Always use `--profile server-release`, never `--release`: the workspace `[profile.release]` sets `panic = 'abort'` to keep the WASM bundle small, so a panic on one malformed upload would abort the entire server process. `[profile.server-release]` inherits release optimizations with `panic = "unwind"`. This lets the server catch unwinding panics during request processing.

## Rust Installation

For native IFC geometry meshing, add `ifc-lite-processing` (the single native entry point, `ifc_lite_processing::process`):

```bash
cargo add ifc-lite-processing
```

```rust
use ifc_lite_processing::{
    process, run_on_geometry_pool, ProcessingRequest, TessellationQuality,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let bytes = std::fs::read("model.ifc")?;
    let request = ProcessingRequest::full_pass().quality(TessellationQuality::High);
    let result = run_on_geometry_pool(|| process(&bytes, &request, &mut ()))?;
    println!("Meshes: {}", result.meshes.len());
    Ok(())
}
```

Use `ifc-lite-core` on its own only when scanning or decoding raw STEP records without meshing. Other crates: `ifc-lite-geometry` (low-level geometry operations), `ifc-lite-export` (glTF/OBJ/USD/STEP/IFC5 export), and `ifc-lite-clash` (clash detection).

The `ifc-build-cache` CLI, which builds the `.ifclite` cache natively, installs from the repository instead of crates.io: see [Native Cache Builder](native-cache.md#installation).

## Python Installation

Native geometry tessellation for Python (no Node, no WASM) is published as [`ifclite-geom`](https://pypi.org/project/ifclite-geom/):

```bash
pip install ifclite-geom
```

Prebuilt wheels ship for CPython 3.9+ on Linux (x86_64, aarch64), macOS (Apple silicon and Intel), and Windows (x64). See the [Python API Reference](../api/python.md) for the API.

## Desktop App (Tauri)

ifc-lite no longer ships its own desktop app. The published `@ifc-lite/*` packages still support native desktop targets (via the platform bridge in `@ifc-lite/geometry`), so you can build your own native Tauri app on top of them. See the [Building for Desktop](desktop.md) guide for a step-by-step walkthrough.

!!! note "Prerequisites for a Desktop Build"
    Building a desktop app on the packages requires the Rust toolchain. See [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/).

### Choosing a runtime

The browser viewer loads the WASM engine and processes selected files locally.
For a native integration, package the Rust engine with your application and
configure filesystem access for the target platform. Test representative models
on the intended hardware. Geometry complexity, available memory and GPU limits
all affect how large a model you can work with.

## Building from Source

For full contributor setup, test commands, and fixture management, see [Development Setup](../contributing/setup.md).

### Prerequisites

- **Node.js** 22.x from 22.22.3, or 24.x from 24.11.1 (`engines` in `package.json`)
- **pnpm** 10 (pinned via `packageManager: pnpm@10.8.1`; `corepack enable` picks it up)
- **Rust** toolchain (the pinned nightly in `rust-toolchain.toml`, installed automatically by `rustup`) - only for WASM builds (and your own desktop builds, if any)

### Clone and Build

```bash
# Clone the repository (no Git LFS: fixtures are fetched on demand)
git clone https://github.com/LTplus-AG/ifc-lite.git
cd ifc-lite

# Install dependencies
pnpm install

# Build all packages (rebuilds WASM when wasm-pack is installed)
pnpm build

# Start the viewer
pnpm dev
```

If you need large IFC benchmark fixtures, fetch only the specific files you plan to use:

```bash
pnpm fixtures tests/models/ara3d/AC20-FZK-Haus.ifc
```

!!! tip "Type-checking without Rust"
    The generated WASM type declarations are committed, so type-checking does
    not require Rust. The WASM runtime itself is gitignored: a fresh checkout
    must either build it with the pinned Rust toolchain and `wasm-pack` or run
    `pnpm build:wasm:fetch` to download the published bundle before the viewer
    can run or bundle. `pnpm build` rebuilds the runtime automatically when the
    Rust tools are installed.

### Rebuilding WASM

If you modify Rust code:

```bash
# Install wasm-pack (if not already installed)
cargo install wasm-pack

# Rebuild WASM (outputs to packages/wasm/pkg)
pnpm build:wasm
```

## CDN Usage

For quick prototyping without a build step:

```html
<script type="module">
  import { parseModel } from 'https://cdn.jsdelivr.net/npm/@ifc-lite/parser@11.10.0/+esm';

  const response = await fetch('model.ifc');
  if (!response.ok) throw new Error(response.statusText);
  const buffer = await response.arrayBuffer();
  const { store, report } = await parseModel(buffer);
  if (report.completeness !== 'complete') {
    throw new Error(`Incomplete parse: ${report.completeness}`);
  }
  console.log('Entities:', store.entityCount);
</script>
```

For geometry processing with WASM, initialize the WASM module explicitly. This example initializes the processor only:

```html
<script type="module">
  import { GeometryProcessor } from 'https://cdn.jsdelivr.net/npm/@ifc-lite/geometry@12.1.4/+esm';
  import initWasm from 'https://cdn.jsdelivr.net/npm/@ifc-lite/wasm@20.1.0/+esm';

  // Initialize WASM with explicit path (required for CDN)
  const wasmUrl = 'https://cdn.jsdelivr.net/npm/@ifc-lite/wasm@20.1.0/pkg/ifc-lite_bg.wasm';
  await initWasm({ module_or_path: wasmUrl });

  const processor = new GeometryProcessor({ enableInstancing: false });
  await processor.init();
  // ... process geometry
</script>
```

!!! note "HTTP Server Required"
    CDN examples must be served from an HTTP server (not `file://`). Use `npx serve .` or `python -m http.server`.

!!! warning "Production Usage"
    For production applications, install packages locally rather than using CDN links.

## Verifying Installation

### Client-Side

```typescript
import { parseModel } from '@ifc-lite/parser';

const response = await fetch('model.ifc');
if (!response.ok) throw new Error(response.statusText);
const buffer = await response.arrayBuffer();
const { store, report } = await parseModel(buffer);
if (report.completeness !== 'complete') {
  throw new Error(`Incomplete parse: ${report.completeness}`);
}

console.log('Schema:', store.schemaVersion);
console.log('Entities:', store.entityCount);
```

### Server Client

```typescript
import { IfcServerClient } from '@ifc-lite/server-client';

const client = new IfcServerClient({ baseUrl: 'http://localhost:3001' });
const health = await client.health();

console.log('Server status:', health.status);
```

### IFC5 Support

```typescript
import { parseIfcx, detectFormat } from '@ifc-lite/ifcx';

const format = detectFormat(buffer); // 'ifc', 'ifcx', 'glb', '3dm', or 'unknown'
if (format === 'ifcx') {
  const result = await parseIfcx(buffer);
  console.log('IFC5 entities:', result.entityCount);
}
```

## Project Structure

After cloning the repository:

```
ifc-lite/
├── rust/                      # Rust/WASM backend
│   ├── core/                  # IFC/STEP parsing
│   ├── geometry/              # Geometry processing
│   ├── processing/            # Streaming / entity scan
│   ├── export/                # glTF / IFC5 export
│   ├── clash/                 # Clash detection
│   ├── ffi/                   # C FFI bindings
│   ├── python/                # Python wheel (ifclite-geom)
│   ├── wasm-bindings/         # JavaScript API
│   └── ...                    # cache, diff, landxml, cloud-import, ...
│
├── packages/                  # TypeScript packages (@ifc-lite/*)
│   ├── parser/                # High-level IFC parser
│   ├── ifcx/                  # IFC5 (IFCX) parser
│   ├── geometry/              # Geometry bridge (WASM)
│   ├── renderer/              # WebGPU rendering
│   ├── cli/                   # Terminal toolkit
│   ├── sdk/                   # Scripting SDK
│   ├── viewer/                # @ifc-lite/viewer-core (CLI 3D viewer)
│   ├── server-client/         # Server SDK
│   ├── create-ifc-lite/       # Project scaffolding CLI
│   └── ...                    # query, data, spatial, export, ids, bcf, ...
│
├── apps/
│   ├── viewer/                # React web application
│   ├── viewer-embed/          # Embeddable viewer
│   ├── landing/               # Landing page
│   ├── server/                # Rust HTTP server
│   ├── cloud-service/         # Hosted Dropbox and Microsoft read gateway
│   ├── autodesk-service/      # Autodesk cloud API gateway
│   ├── autodesk-exchange-worker/ # Windows .NET Autodesk Data Exchange worker
│   ├── certify-web/           # certify.ifclite.dev: check files, verify receipts
│   ├── certify-service/       # Signs receipts for files checked by the verified programs
│   └── report-service/        # Private model reports and GitHub issue submission
│
└── docs/                      # Documentation (MkDocs)
```

## Next Steps

- [Quick Start Guide](quickstart.md) - Parse your first IFC file
- [Server Guide](server.md) - Set up server-based processing
- [Browser Requirements](browser-requirements.md) - Check WebGPU support
- [API Reference](../api/typescript.md) - Explore the API
