/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runtime namespace builder for the QuickJS bridge.
 *
 * Kept separate from `bridge-schema.ts` so eager schema/typegen consumers
 * (`NAMESPACE_SCHEMAS`) do not pull the QuickJS marshaling, unmarshaling,
 * and async host-work runtime onto the viewer startup path.
 */

import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import type { BimContext } from '@ifc-lite/sdk';
import type { Capability } from '@ifc-lite/extensions';
import type { SandboxPermissions } from './types.js';
import type { DecodeValue } from './bridge-unmarshal.js';
import { HostWorkQueue, isThenable } from './bridge-async.js';
import { isUint8Array, marshalValue, type Uint8ArrayMarshaler } from './bridge-marshal.js';
import { unmarshalArgs } from './bridge-unmarshal.js';
import { creatorRegistry } from './creator-registry.js';
import { buildNetworkNamespace } from './bridge-network.js';
import { buildSemanticNamespace } from './bridge-semantic.js';
import type { FetchTransport } from './network-request.js';
import type { SemanticRuleRunner } from './semantic-rules.js';
import {
  NAMESPACE_SCHEMAS,
  type BridgeCallContext,
  type MethodSchema,
  type NamespaceSchema,
} from './bridge-namespaces.js';

/**
 * Build all schema-defined namespaces on the `bim` handle.
 * Skips namespaces whose permission is disabled.
 *
 * `networkGrants` builds `bim.network`'s schema fresh per sandbox (unlike
 * every other namespace, which is a static entry in `NAMESPACE_SCHEMAS`):
 * the allow-list it closes over is the actual `network.fetch:<host>`
 * grants for the running graph, not something a static table can hold.
 * Passing none is the same as passing an empty grant list — every host is
 * refused, which matches the `network` permission defaulting to `false`.
 */
export function buildSchemaNamespaces(
  vm: QuickJSContext,
  bimHandle: QuickJSHandle,
  sdk: BimContext,
  permissions: Required<SandboxPermissions>,
  context: BridgeCallContext,
  hostWork: HostWorkQueue,
  networkGrants: readonly Capability[] = [],
  networkTransport?: FetchTransport,
  semanticGrants: readonly Capability[] = [],
  semanticRunner?: SemanticRuleRunner,
): void {
  // Replace typegen placeholders with namespaces scoped to this sandbox's real grants.
  const { decode } = hostWork.getValueDecoder(vm);
  const uint8ArrayMarshaler = hostWork.getUint8ArrayMarshaler(vm);
  const realNetwork = buildNetworkNamespace(networkGrants, networkTransport);
  const realSemantic = buildSemanticNamespace(semanticGrants, semanticRunner);
  const schemas = NAMESPACE_SCHEMAS.map((s) =>
    s.name === 'network' ? realNetwork : s.name === 'semantic' ? realSemantic : s,
  );
  for (const schema of schemas) {
    if (!permissions[schema.permission]) continue;
    buildNamespace(vm, bimHandle, sdk, schema, context, hostWork, decode, uint8ArrayMarshaler);
  }
}

function buildNamespace(
  vm: QuickJSContext,
  bimHandle: QuickJSHandle,
  sdk: BimContext,
  schema: NamespaceSchema,
  context: BridgeCallContext,
  hostWork: HostWorkQueue,
  decode: DecodeValue,
  uint8ArrayMarshaler: Uint8ArrayMarshaler,
): void {
  // try/finally, not a bare sequence: a throw anywhere in the registration
  // loop would otherwise orphan `nsHandle` (and the in-flight `fn`), and an
  // orphaned handle makes the runtime's own dispose() abort the WASM module
  // — see disposeOrphan() below for the full mechanism (#1905).
  const nsHandle = vm.newObject();
  try {
    for (const method of schema.methods) {
      const fn = vm.newFunction(method.name, (...handles: QuickJSHandle[]) => {
        // Host-side errors (capability denials, SDK exceptions, type
        // errors) MUST be re-thrown as a plain `Error` with a string
        // message. Throwing a custom Error subclass — or any non-plain
        // object — across the QuickJS native-callback boundary leaves
        // the realm in a corrupt state: a subsequent handle access
        // throws "Lifetime not alive". Normalising to a plain Error
        // here keeps the failure a clean, catchable script exception.
        const label = `bim.${schema.name}.${method.name}`;
        try {
          const nativeArgs = unmarshalArgs(vm, handles, method.args, decode, context.jsonBridgeArguments);
          // `hostWork.signal` is read here, per call, rather than captured when
          // the namespace is built: the queue swaps in a fresh controller after
          // a run gives up waiting, so a cached signal would hand every later
          // run on this sandbox one that is already aborted.
          const result = method.call(sdk, nativeArgs, { ...context, hostSignal: hostWork.signal });
          // An async method's failure is a *rejection*, never a throw, so the
          // catch below can never see it. Marshalling the promise as a value
          // was worse than useless: `marshalValue` found no own properties on
          // it and handed the script `{}`, so the call reported a clean pass
          // carrying nothing while the rejection escaped as an unhandled host
          // error and killed the page's run (#2305). Hand the realm a real
          // promise instead — see bridge-async.ts.
          if (isThenable(result)) {
            // The resolved value goes through `marshalReturn` with this
            // method's declared `returns`, exactly as the synchronous path
            // does. Marshalling it with `marshalValue` instead would have made
            // an async method's conversion silently diverge from its own
            // schema: a `returns: 'string'` method would hand a number back as
            // a number rather than the `vm.null` the contract promises.
            return hostWork.adopt(vm, result, label, (ctx, value) =>
              marshalReturn(ctx, value, method.returns, uint8ArrayMarshaler) ?? ctx.undefined,
            );
          }
          return marshalReturn(vm, result, method.returns, uint8ArrayMarshaler);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          // Many `call:` implementations already name themselves in the message
          // they throw (`bim.clash.run: elements must be an array…`), so an
          // unconditional prefix rendered them as
          // "bim.clash.run: bim.clash.run: …". Prefix only what is not already
          // attributed.
          throw new Error(msg.startsWith(`${label}:`) ? msg : `${label}: ${msg}`);
        }
      });
      try {
        vm.setProp(nsHandle, method.name, fn);
      } finally {
        fn.dispose();
      }
    }

    vm.setProp(bimHandle, schema.name, nsHandle);
  } finally {
    nsHandle.dispose();
  }
}

export function disposeSchemaNamespaceSession(context: BridgeCallContext): void {
  creatorRegistry.removeSession(context.sandboxSessionId);
}

/** Marshal a native JS value back to a QuickJS handle */
function marshalReturn(
  vm: QuickJSContext,
  value: unknown,
  type: MethodSchema['returns'],
  uint8ArrayMarshaler: Uint8ArrayMarshaler,
): QuickJSHandle | undefined {
  switch (type) {
    case 'void':
      return undefined;
    case 'string':
      return typeof value === 'string' ? vm.newString(value) : vm.null;
    case 'stringOrUint8Array':
      if (typeof value === 'string') return vm.newString(value);
      if (isUint8Array(value)) return uint8ArrayMarshaler.marshal(vm, value);
      return vm.null;
    case 'value':
      return marshalValue(vm, value);
  }
}
