# Rendering Pipeline

Detailed architecture of the WebGPU rendering system.

## Overview

The rendering pipeline (`@ifc-lite/renderer`) transforms mesh data into pixels on screen. Key design decisions:

- **Reverse-Z depth** (`depthCompare: 'greater'`, depth cleared to 0): near-uniform depth precision without a logarithmic depth trick.
- **Double-sided rendering** (`cullMode: 'none'` on every pipeline): IFC winding order is not reliably outward, so backface culling is disabled.
- **Per-entity depth nudge ("z-hash")**: the vertex shader hashes the entity ID (Knuth multiplicative hash) into a tiny deterministic depth offset, so coplanar faces from different entities never z-fight.
- **Color batching + GPU instancing**: non-instanced meshes are merged into per-color batches; repeated mapped geometry renders as instanced shards (one template, many transforms).

```mermaid
flowchart TB
    subgraph Input["Input"]
        Meshes["Mesh Buffers"]
        Camera["Camera State"]
        Lights["Lighting"]
    end

    subgraph Prepare["Preparation"]
        Cull["Frustum Culling"]
        Sort["Depth Sorting"]
        Batch["Batching"]
    end

    subgraph GPU["GPU Pipeline"]
        Vertex["Vertex Shader"]
        Raster["Rasterization"]
        Fragment["Fragment Shader"]
        Depth["Depth Test"]
        Blend["Blending"]
    end

    subgraph Output["Output"]
        Canvas["Canvas"]
    end

    Input --> Prepare --> GPU --> Output
```

## WebGPU Architecture

### Device Initialization

```mermaid
sequenceDiagram
    participant App
    participant Navigator
    participant Adapter
    participant Device

    App->>Navigator: navigator.gpu
    Navigator-->>App: GPU object
    App->>Navigator: requestAdapter()
    Navigator-->>App: GPUAdapter
    App->>Adapter: requestDevice()
    Adapter-->>App: GPUDevice
    App->>App: Create pipelines
```

### Resource Hierarchy

```mermaid
classDiagram
    class GPUDevice {
        +createBuffer()
        +createTexture()
        +createShaderModule()
        +createRenderPipeline()
        +createBindGroup()
    }

    class GPUBuffer {
        +GPUBufferUsage usage
        +number size
        +mapAsync()
        +getMappedRange()
        +unmap()
    }

    class GPURenderPipeline {
        +GPUVertexState vertex
        +GPUFragmentState fragment
        +GPUPrimitiveState primitive
        +GPUDepthStencilState depthStencil
    }

    class GPUBindGroup {
        +GPUBindGroupLayout layout
        +GPUBindGroupEntry[] entries
    }

    GPUDevice --> GPUBuffer
    GPUDevice --> GPURenderPipeline
    GPUDevice --> GPUBindGroup
```

## Buffer Management

### Buffer Types

```mermaid
flowchart LR
    subgraph Vertex["Vertex Data"]
        Positions["positions: Float32Array"]
        Normals["normals: Float32Array"]
        UVs["uvs: Float32Array"]
    end

    subgraph Index["Index Data"]
        Indices["indices: Uint32Array"]
    end

    subgraph Uniform["Uniform Data"]
        Camera["camera: mat4x4"]
        Model["model: mat4x4"]
        Color["color: vec4"]
    end

    subgraph GPU["GPU Buffers"]
        VBO["Vertex Buffers"]
        IBO["Index Buffer"]
        UBO["Uniform Buffers"]
    end

    Vertex --> VBO
    Index --> IBO
    Uniform --> UBO
```

### Buffer Layout

```typescript
// Flat mesh vertex layout: MESH_VERTEX_BUFFERS in
// packages/renderer/src/instanced-vertex-layout.ts, used by pipeline.ts
const vertexBufferLayout: GPUVertexBufferLayout = {
  arrayStride: 28, // 7 * 4 bytes
  attributes: [
    { shaderLocation: 0, offset: 0,  format: 'float32x3' }, // position
    { shaderLocation: 1, offset: 12, format: 'float32x3' }, // normal
    { shaderLocation: 2, offset: 24, format: 'uint32'    }, // entityId (globalId)
  ]
};

// Interleaved vertex data
// [px, py, pz, nx, ny, nz, entityId, ...]
```

The same file defines the 12-byte lattice-quantized batch layout
(`QUANTIZED_VERTEX_BUFFERS`: `uint16x4` position plus packed octahedral normal,
then the `uint32` entity lane) and `TEXTURED_HIGHLIGHT_VERTEX_BUFFERS`, which
reads only the flat attributes over a textured piece's 36-byte buffer. The
textured pipeline itself declares its 36-byte layout inline in `pipeline.ts`:
the flat attributes plus a `float32x2` UV at offset 28 (`shaderLocation: 12`).

The per-vertex `entityId` is the federated global ID (`expressId + model idOffset`). It drives picking, the selection/ghost highlight, and the anti-z-fighting depth nudge; the low 24 bits are the picking ID and the high 8 bits carry a color salt used by multi-layer walls so coincident layer caps of the SAME parent entity still get distinct nudges.

## Shader Architecture

### Vertex Shader

Simplified from `packages/renderer/src/shaders/main.wgsl.ts`:

```wgsl
struct VertexInput {
    @location(0) position: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) entityId: u32,
}

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) worldPos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) @interpolate(flat) entityId: u32,
}

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;

    let worldPos = uniforms.model * vec4(input.position, 1.0);
    // Relative-to-eye drawables use the translation-free matrix on the
    // camera-relative position (see renderer-relative-to-eye.md).
    let eyePos = rtePosition(input.position).xyz;
    let rte = (uniforms.flags.x & RTE_DRAWABLE_FLAG) != 0u;
    output.position = select(uniforms.viewProj * worldPos,
                             uniforms.rteViewProj * vec4(eyePos, 1.0), rte);

    // Anti z-fighting: deterministic per-entity depth nudge
    // (flatNudgeHash, shaders/entity-color-table.wgsl.ts). Knuth
    // multiplicative hash spreads IDs across 0-255; low 24 bits are the
    // picking id, high 8 bits a colour salt for layered walls.
    let zHash = flatNudgeHash(input.entityId);
    output.position.z = nudgedClipZ(output.position, zHash, uniforms.viewProj);

    output.worldPos = worldPos.xyz;
    output.normal = uniforms.normalMatrix * input.normal;
    output.entityId = input.entityId;
    return output;
}
```

The instanced variant (`vs_instanced`) reads the model matrix, entityId, color, and flags per occurrence from the instance buffer instead.

### Orthographic geometric visibility (#6729)

Orthographic frames first replay the actual opaque draw submissions into an
unbiased `depth32float` attachment at the scene's MSAA sample count. The
`OpaqueVisibilityPass` intercepts those submissions, so full and partial
batches, instances, individual meshes and textured draws share the existing
visibility decisions and exact GPU buffers. The derived depth fragment invokes
the original fragment eligibility, preserving clipping and texture cutouts.
Perspective frames return the original render pass directly.

Colour and visible selection/hover masks compare their unbiased geometric depth
with the matching prepass sample before applying the existing coplanar depth
rank. This prevents hash rank from pulling a farther opaque face through a
nearer one. The deliberate hidden-selection silhouette remains independent.
Both prepass storage and acceptance use the same sample-interpolated depth;
mixing that value with fixed-function MSAA depth does not reliably compare the
same raster position on all backends.

Acceptance permits four float32 ULPs for numerical coincidence, independent of
entity rank. This is a numerical tie interval, not a physical clearance promise
for every positive separation: sufficiently close surfaces at extreme depth
ranges can still tie. The paired ray/plane witness requires correct ownership
at 1/4/30mm separation over 5.2m, 40m and 1km depth ranges, both draw orders,
five orbit angles, all mesh vertex families and MSAA 1/4. Existing coplanar and
clip-plane viewer tests cover the ranking and clipping contracts separately.

The extra depth attachment and opaque replay cost apply to orthographic frames.
GPU timing reports the additional `opaque-visibility` pass separately. The depth
attachment is released when switching back to perspective. Colour/depth variants
use asynchronous pipeline validation; an orthographic frame that needs a pending
variant is discarded before submission and requested again when validation
finishes. Failed variants reach renderer diagnostics, never an unconstrained
colour-pipeline fallback.

### Fragment Shader

The fragment shader (simplified) shades double-sided, applies the section plane / clip box discards, and writes a SECOND render target carrying the entity ID for picking:

```wgsl
struct FragmentOutput {
    @location(0) color: vec4<f32>,
    @location(1) objectIdEncoded: vec4<f32>, // rgba8unorm, 24-bit entity id
}

@fragment
fn fs_main(input: VertexOutput) -> FragmentOutput {
    // Section plane / clip box test (discard clipped fragments)
    // ... see Section Planes below ...

    // Double-sided lighting: flip the normal toward the viewer
    var N = normalize(input.normal);
    // ... diffuse + specular + ambient shading ...

    var out: FragmentOutput;
    out.color = vec4(finalColor, materialAlpha);
    out.objectIdEncoded = encodeId24(input.entityId);
    return out;
}
```

## Render Loop

### Frame Structure

```mermaid
flowchart TB
    subgraph Frame["Frame"]
        Begin["Begin Frame"]
        Update["Update Uniforms"]
        Cull["Frustum Cull"]
        Encode["Encode Commands"]
        Submit["Submit"]
        Present["Present"]
    end

    Begin --> Update --> Cull --> Encode --> Submit --> Present
```

### Command Encoding

```typescript
render(): void {
  // Begin frame
  const commandEncoder = device.createCommandEncoder();

  const renderPass = commandEncoder.beginRenderPass({
    colorAttachments: [{
      view: context.getCurrentTexture().createView(),
      clearValue: { r: 0.95, g: 0.95, b: 0.95, a: 1.0 },
      loadOp: 'clear',
      storeOp: 'store'
    }],
    depthStencilAttachment: {
      view: depthTexture.createView(),
      depthClearValue: 0.0, // Reverse-Z: clear to far (0), test 'greater'
      depthLoadOp: 'clear',
      depthStoreOp: 'store'
    }
  });

  // Set pipeline
  renderPass.setPipeline(renderPipeline);

  // Draw color batches (opaque first, then transparent back-to-front)
  for (const batch of visibleBatches) {
    renderPass.setBindGroup(0, batch.bindGroup);
    renderPass.setVertexBuffer(0, batch.vertexBuffer);
    renderPass.setIndexBuffer(batch.indexBuffer, 'uint32');
    renderPass.drawIndexed(batch.indexCount);
  }

  // Draw instanced shards (one template, many occurrences)
  for (const shard of instancedTemplates) {
    renderPass.setPipeline(instancedPipeline);
    renderPass.setVertexBuffer(0, shard.vertexBuffer);
    renderPass.setVertexBuffer(1, shard.instanceBuffer);
    renderPass.setIndexBuffer(shard.indexBuffer, 'uint32');
    renderPass.drawIndexed(shard.indexCount, shard.instanceCount);
  }

  renderPass.end();

  // Submit
  device.queue.submit([commandEncoder.finish()]);
}
```

## Frustum Culling

Culling happens at two granularities: an optional spatial index answers `queryFrustum` for per-entity visibility, and each color batch / instanced shard is AABB-tested against the frustum planes before it is drawn. If culling fails, the renderer falls back to drawing everything.

### Culling Pipeline

```mermaid
flowchart TB
    subgraph Input["Input"]
        Camera["Camera Frustum"]
        Meshes["All Meshes"]
    end

    subgraph Cull["Culling"]
        Extract["Extract Frustum Planes"]
        Test["Test AABB vs Planes"]
        Filter["Filter Visible"]
    end

    subgraph Output["Output"]
        Visible["Visible Meshes"]
    end

    Input --> Cull --> Output
```

### AABB-Frustum Test

```typescript
interface Frustum {
  planes: Plane[]; // 6 planes: near, far, left, right, top, bottom
}

interface AABB {
  min: Vector3;
  max: Vector3;
}

function isVisible(aabb: AABB, frustum: Frustum): boolean {
  for (const plane of frustum.planes) {
    // Get positive vertex (furthest along plane normal)
    const pVertex = {
      x: plane.normal.x > 0 ? aabb.max.x : aabb.min.x,
      y: plane.normal.y > 0 ? aabb.max.y : aabb.min.y,
      z: plane.normal.z > 0 ? aabb.max.z : aabb.min.z
    };

    // If positive vertex is behind plane, AABB is outside
    if (dot(plane.normal, pVertex) + plane.d < 0) {
      return false;
    }
  }
  return true;
}
```

## Selection & Picking

### ID Buffer Approach

```mermaid
flowchart TB
    subgraph Render["Render Passes"]
        Main["Main Pass<br/>(colors)"]
        ID["ID Pass<br/>(entity IDs)"]
    end

    subgraph Pick["Picking"]
        Click["Mouse Click"]
        Read["Read ID Pixel"]
        Decode["Decode Entity ID"]
    end

    subgraph Result["Result"]
        Entity["Selected Entity"]
    end

    Render --> Pick --> Result
```

### ID Encoding

The picked ID is the 24-bit picking portion of the per-vertex `entityId` (the high 8 bits are the colour salt and are masked off), encoded into an `rgba8unorm` attachment by `encodeId24`. The pick pass (`packages/renderer/src/picker.ts`) mirrors the main pass exactly: same discards (section plane, clip box, hidden flags), plus a dedicated instanced pick pipeline for instanced shards, so anything visible is pickable and nothing else.

Alongside the ID, the pick readback samples the depth buffer and unprojects it through the inverse view-projection matrix to get the world-space hit point:

```typescript
// Reverse-Z: depth = 1 is the near plane, depth = 0 means "missed
// everything" (the clear value survived), so 0 returns null.
function unprojectPickSample(viewProj, pickX, pickY, width, height, depth) {
  if (!Number.isFinite(depth) || depth <= 0) return null;
  const ndcX = ((pickX + 0.5) / width) * 2 - 1;
  const ndcY = 1 - ((pickY + 0.5) / height) * 2;
  return transformPoint(invert(viewProj), { x: ndcX, y: ndcY, z: depth });
}
```

The decoded ID is a **global ID**; the application resolves it back to `{ modelId, expressId }` via the federation registry (see [Federation](federation.md)). A BVH-based CPU raycaster (`bvh.ts`, `raycast-engine.ts`) complements GPU picking for snapping and measurement.

### Pick routes

`PickingManager` chooses one of three routes per pick (click, hover and rectangle select alike):

| Route | When | What the pick pass draws |
|---|---|---|
| Per-piece meshes | the visible pieces missing a pick mesh fit `MAX_PICK_MESH_CREATION` (500) | one GPU mesh per visible piece, hydrated from the CPU copy |
| Colour batches | over that budget, or CPU geometry released (#10264 S1) | the scene's own batch and textured vertex buffers, whole |
| CPU raycast | neither GPU route can answer for every drawable | nothing; triangles (or boxes for a marquee) on the CPU |

The batch route (`lane-pick-pass.ts`, `pick-lane-route.ts`) reads the entity from the per-vertex lane the colour pass already uses: the low 24 bits under the batch's anchor, like section exclusions. Flat (28-byte), textured (36-byte) and quantized (12-byte) layouts each have a pipeline variant. Because a batch is drawn whole, hide/isolate is a fragment test against the shared sorted id table (`entity-visibility-table.ts`, see [Batching Strategy](#batching-strategy)); section planes, extra planes, crop boxes and section exclusions discard as in the flat pick pass. Instanced occurrences, point splats and non-hydrated individual meshes share the same pass and depth target. A single click draws only the batches whose bounds the texel-centre line meets, scissored to that texel.

The route never answers partially. It falls back to the CPU raycast when batches are pending a rebuild or being finalized, a batch the ray meets is evicted from the GPU, a batch's ids span more than one 2^24 page or exceed the 30-bit sample, the instanced pick pipeline is missing while instanced occurrences exist, or the backend rejected the batch pipelines. An edit landing while the readback is in flight voids the pick.

## Section Planes

### Clipping Implementation

```mermaid
flowchart LR
    subgraph Input["Input"]
        Plane["Clip Plane"]
        Fragment["Fragment Position"]
    end

    subgraph Test["Distance Test"]
        Dot["dot(normal, position) - w"]
        Compare["distance × side > 0?"]
    end

    subgraph Output["Output"]
        Discard["discard"]
        Keep["keep"]
    end

    Input --> Test
    Compare -->|Yes| Discard
    Compare -->|No| Keep
```

### Section Shader

The section plane rides in the shared frame uniforms (a `vec4`: xyz = normal, w = distance) with enable and flip bits in the flags word; additional cutting planes in `extraClip` (#7545) cut the same way; a separate axis-aligned **clip box** (crop box) discards fragments outside an AABB. Both cuts apply to every model in the federated scene, and the pick pass applies the same discards.

```wgsl
// Simplified from sectionClipped() in shaders/mesh-uniforms.wgsl.ts.
// flags.y: bit 0 = section enabled, bit 1 = flipped, bit 2 = clip box.
// p is camera-relative for RTE drawables, world space otherwise.
if (!excluded && (uniforms.flags.y & 1u) == 1u) {
    let side = select(1.0, -1.0, (uniforms.flags.y & 2u) == 2u);
    // Cut away ABOVE the plane (or below, when flipped).
    if ((dot(p, uniforms.sectionPlane.xyz) - uniforms.sectionPlane.w) * side > 0.0) { discard; }
}
// Extra planes (extraClip), then the clip box: discard OUTSIDE the AABB.
```

Entities listed in the section exclusions (`excluded`) skip the plane cuts but not the clip box.

Section caps and the 2D section overlay are drawn by dedicated passes (`section-cap-style.ts`, `section-2d-overlay.ts`).

## Transparency

### Order-Independent Transparency

```mermaid
flowchart TB
    subgraph Sort["Depth Sorting"]
        Opaque["Render Opaque<br/>(front to back)"]
        Trans["Render Transparent<br/>(back to front)"]
    end

    subgraph Blend["Blending"]
        Src["Source: SrcAlpha"]
        Dst["Dest: OneMinusSrcAlpha"]
    end

    Opaque --> Trans --> Blend
```

### Blend State

```typescript
const transparentPipeline = device.createRenderPipeline({
  // ...
  fragment: {
    targets: [{
      format: 'bgra8unorm',
      blend: {
        color: {
          srcFactor: 'src-alpha',
          dstFactor: 'one-minus-src-alpha',
          operation: 'add'
        },
        alpha: {
          srcFactor: 'one',
          dstFactor: 'one-minus-src-alpha',
          operation: 'add'
        }
      }
    }]
  }
});
```

## Performance Optimization

### Batching Strategy

```mermaid
flowchart TB
    subgraph Before["Before Batching"]
        D1["Draw 1"]
        D2["Draw 2"]
        D3["Draw 3"]
        D4["..."]
        DN["Draw N"]
    end

    subgraph After["After Batching"]
        B1["Batch 1<br/>(same color)"]
        B2["Batch 2"]
        B3["Batch 3"]
    end

    Before -->|"Combine"| After
```

Meshes sharing a color are merged into one `BatchedMesh` (one vertex/index buffer, one draw call), reducing N per-mesh draws to roughly 100-500 batches. Per-entity state (selection, hide, ghost) still works inside a batch because the entity ID travels per vertex. A color group whose geometry would exceed the GPU's `maxBufferSize` is split into overflow buckets automatically.

Hide and isolate inside a batch (#10264 S2). `batch-visibility.ts` classifies each batch once per visibility change: fully hidden batches are skipped, fully visible ones draw as before, and a partly hidden one draws whole from its own buffers with `MESH_FLAG_ENTITY_VISIBILITY` set in its mesh uniform. The fragment resolves the full entity id from the vertex lane under the batch's anchor and discards it when `entityVisible` says so. The table (`entity-visibility-table.ts`) is one sorted id image per device, bound at group 3 binding 1 beside the section exclusions, so `fs_main` and everything derived from it (ghost, the orthographic visibility replay), the shadow pass's fragment stage and the batch pick pass read the same rule as `isEntityVisible`. The renderer uploads it only when the visibility epoch moves. A partly hidden batch that cannot be tested (the table exceeds the device's storage binding limit, or its ids span two 2^24 pages so no lane anchor exists) is left out and counted as not resident; it is never drawn with its hidden entities. Only colour splits still cut sub-batches from CPU pieces: X-Ray alpha and lens promotion, each restricted to the visible ids, and only while the batch can be partitioned.

Entity layers (#14772). A batch that wants such a split but has no CPU pieces to cut (a model reopened from its stored copy, a released scene, a colour-merged piece) is drawn from its own buffers once per subset, in the place the sub-batches would have been drawn: solid subsets first, see-through ones after. Each draw has its own mesh uniform and runs the hide/isolate test above, but binds a table of its own at group 3 binding 1 (`SectionExclusions.layerBindGroup`): the subset as an isolation, or everything else in the batch as hidden, whichever is shorter. No shader knows about layers, so every other draw costs what it did; a further test in `fs_main` made the main pass of a plain view about 40% slower on an Apple GPU. `entity-layers.ts` holds the tables and uniforms while the X-Ray, colour and visibility state holds. Only a batch with mixed opacities pays for it, with one more draw per opacity. The layers go back once the scene no longer draws the batch: evicted, taken apart or closed. While their buffer is growing past 64 KiB the batch draws whole at the lowest alpha of its visible entities; a new frame is asked for once WebGPU confirms the larger buffer, and if it refuses, the batch stays that way. `Renderer.pendingFrameTables` says when the last frame lacked this table or the hide/isolate one, so a capture renders again before it reads the pixels, and takes no picture when the table does not come in time.

That last resort also covers more than eight opacities in one batch.

Opaque partly hidden draws use the discard pipeline instead of the discard-free twin.

Selection and hover highlight from the batches (#10264 S3). A colour batch holding a selected entity is drawn again at the end of the colour pass, whole, from its own buffers, through the selection pipeline (no depth write, `greater-equal`); `MESH_FLAG_HIGHLIGHTED_ENTITIES` makes the fragment keep only the entities of a second sorted id table, the visible selection (`entity-highlight-table.ts`, group 3 binding 2). The same draws, with the same uniforms, feed the selection outline masks. The hover outline draws the batches holding the hovered entity into the hover mask with `MESH_FLAG_ONE_ENTITY`, keeping only the entity named in `flags.w`, so following the pointer never rewrites a shared table. The batch's vertices are the ones the colour pass drew, so the highlight is coincident with them; quantized batches use a quantized selection pipeline and their dequantization uniforms. `batch-highlight.ts` draws an entity this way only when every batch holding it can: GPU resident, with a lane anchor, and with a highlight pipeline for its layout, and not when another federated model's entry shares its id in a batch while the selection is scoped to one model. Such entities, an item filter (`selectedItemId`, which the lane cannot carry) while the CPU pieces are in memory, and every entity while the table cannot be held yet keep the per-entity copies built from CPU pieces (`selection-hydration.ts`), so no entity is highlighted in part. Textured pieces keep borrowing their own buffers, and instanced occurrences keep their per-instance selected flag.

### Instancing

Repeated mapped geometry (`IfcMappedItem`) arrives from the geometry pipeline as instanced shards: one template mesh plus per-occurrence data. Occurrence state (hide/select) is updated by rewriting the flags lane; if the backend rejects the instanced pipeline, the same occurrences fall back to CPU-expanded flat meshes with identical visuals (CPU parity).

```typescript
// Instance buffer layout: second entry of INSTANCED_VERTEX_BUFFERS
// (packages/renderer/src/instanced-vertex-layout.ts); stride is
// INSTANCE_STRIDE_BYTES in instanced-render.ts
const instanceBufferLayout: GPUVertexBufferLayout = {
  arrayStride: 88, // mat4 (64) + entityId (4) + rgba (16) + flags (4)
  stepMode: 'instance',
  attributes: [
    { shaderLocation: 3, offset: 0,  format: 'float32x4' }, // instMat col0
    { shaderLocation: 4, offset: 16, format: 'float32x4' }, // col1
    { shaderLocation: 5, offset: 32, format: 'float32x4' }, // col2
    { shaderLocation: 6, offset: 48, format: 'float32x4' }, // col3
    { shaderLocation: 7, offset: 64, format: 'uint32'    }, // entityId
    { shaderLocation: 8, offset: 68, format: 'float32x4' }, // rgba
    { shaderLocation: 9, offset: 84, format: 'uint32'    }, // flags (bit 0 = selected, bit 1 = hidden)
  ]
};

// Draw instanced
renderPass.drawIndexed(indexCount, instanceCount);
```

A third per-instance stream (locations 10 and 11) carries each occurrence's
relative-to-eye `(drawable - camera)` delta as high/low `float32x4` lanes,
packed by `instanced-rte.ts` once per template per camera change.

## Frame Statistics

```mermaid
gantt
    title Frame Timeline (60 FPS = 16.67ms)
    dateFormat X
    axisFormat %Lms

    section CPU
    Update Camera     :a1, 0, 1
    Frustum Cull      :a2, 1, 2
    Sort Transparent  :a3, 2, 3
    Encode Commands   :a4, 3, 5

    section GPU
    Vertex Processing :b1, 5, 8
    Rasterization     :b2, 8, 11
    Fragment Processing :b3, 11, 14
    Present           :b4, 14, 17
```

### Performance Metrics

| Metric | Target | Notes |
|--------|--------|-------|
| FPS | 60 | Minimum for smooth |
| Draw calls | < 1000 | Per frame |
| Triangles | < 5M | Visible |
| GPU memory | < 512 MB | Total |

## Next Steps

- [Coordinate Handling](coordinate-handling.md) - RTC handling for large coordinates
- [Overview](overview.md) - System architecture
- [API Reference](../api/typescript.md) - Renderer API
