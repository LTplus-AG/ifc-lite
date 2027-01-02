/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Minimal ambient declaration for the optional peer dependency
 * `@ifc-lite/sandbox`. Kept internal to `@ifc-lite/sdk` (not emitted to
 * `dist/`) so `packages/sdk` compiles without a circular workspace
 * devDependency on `@ifc-lite/sandbox`.
 */
declare module '@ifc-lite/sandbox' {
  export function createSandbox(bimContext: unknown, config?: unknown): Promise<unknown>;
  export function transpileTypeScript(tsCode: string): Promise<string>;
  export const DEFAULT_PERMISSIONS: Record<string, unknown>;
  export const DEFAULT_LIMITS: Record<string, unknown>;
  export const NAMESPACE_SCHEMAS: unknown;
}
