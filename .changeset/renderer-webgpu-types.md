---
"@ifc-lite/renderer": patch
"@ifc-lite/drawing-2d": patch
---

Move `@webgpu/types` from `devDependencies` to `dependencies` and ship TypeScript < 6.0 declaration entry points that reference it, so projects on TypeScript 5.x with strict settings and `skipLibCheck: false` can import `@ifc-lite/renderer` (all four entry points) and `@ifc-lite/drawing-2d` without installing or configuring `@webgpu/types` themselves. Projects on TypeScript 6.0 and newer continue to receive the plain `dist/*.d.ts` files so the built-in `DOM` WebGPU declarations do not collide with `@webgpu/types`.

A project on TypeScript 5.x that already depends on `@webgpu/types` needs a single installed version of it, `0.1.44` or a later `0.1.x`; two different copies declare the same globals twice.
