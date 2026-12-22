/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { JSONSchemaType } from 'ajv';
import type { LayerRegistryClient } from '@/lib/layers/registry-client';
import { unavailable } from './refusals';
import { coordinationSources } from '@/services/coordination-hosts';
import { ensureBuiltInSourceProviders } from '@/services/sources/source-host-context';
import { coordinationOutputSchema } from './coordination-outputs';
import { operation, viewerOperation, type Effect, type OperationContext, type ViewerOperationContext } from './contract';

export async function withLayerRegistry<T>(run: (client: LayerRegistryClient) => Promise<T>): Promise<T> {
  const [{ LayerRegistryClient, RegistryError }, { useViewerStore }] = await Promise.all([
    import('@/lib/layers/registry-client'), import('@/store'),
  ]);
  const client = LayerRegistryClient.fromCollabConfig(useViewerStore.getState().collabSelfToken ?? undefined);
  if (!client || client.authorizationDenied) throw unavailable('Native layer registry is unavailable.');
  try {
    return await run(client);
  } catch (err) {
    if (err instanceof RegistryError && err.status === 401) throw unavailable('Native layer registry is unavailable.');
    throw err;
  }
}

function metadata(id: string, description: string, effects: readonly Effect[]) {
  return { outputSchema: coordinationOutputSchema(id), policy: { ...(effects.includes('model') ? { model: 'native-reviewed' as const } : {}), ...(effects.includes('artifact') ? { artifact: 'native-export' as const } : {}), ...(effects.includes('network') ? { network: 'native-provider' as const } : {}) }, id, owner: id.split('.')[0], description, effects,
    capability: effects.every(effect => effect === 'read') ? 'read' as const : 'commands-and-edits' as const, implementation: 'native-store' as const };
}
export function coordination<T>(id: string, description: string, effects: readonly Effect[], schema: JSONSchemaType<T>, handler: (input: T, context: ViewerOperationContext) => unknown | Promise<unknown>) {
  return viewerOperation(metadata(id, description, effects), schema, handler);
}
export function sourceCoordination<T>(id: string, description: string, effects: readonly Effect[], schema: JSONSchemaType<T>, handler: (input: T, context: ViewerOperationContext) => unknown | Promise<unknown>) {
  return viewerOperation({
    ...metadata(id, description, effects),
    async load() { await ensureBuiltInSourceProviders(coordinationSources()); },
  }, schema, handler);
}
export function modelCoordination<T>(id: string, description: string, effects: readonly Effect[], schema: JSONSchemaType<T>, handler: (input: T, context: OperationContext) => unknown | Promise<unknown>) {
  return operation(metadata(id, description, effects), schema, handler);
}
export const idSchema: JSONSchemaType<{ id: string }> = { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['id'], additionalProperties: false };
export const textSchema: JSONSchemaType<{ value: string }> = { type: 'object', properties: { value: { type: 'string', maxLength: 1000000 } }, required: ['value'], additionalProperties: false };
export const boolSchema: JSONSchemaType<{ value: boolean }> = { type: 'object', properties: { value: { type: 'boolean' } }, required: ['value'], additionalProperties: false };
