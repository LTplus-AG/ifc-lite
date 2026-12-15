/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The few things the protocol needs from the platform, as structural types,
 * so the package carries no DOM dependency and tests can use Node's
 * `MessageChannel`.
 */

export interface PortLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  /** Where available (browsers that ship it, Node): fired when the other side closed or was collected. */
  addEventListener?(type: 'close', listener: () => void): void;
}

export interface ChannelLike { port1: PortLike; port2: PortLike }

/** A window to post to: an iframe's `contentWindow`, `window.open`'s result, `window.parent`. */
export interface WindowLike {
  postMessage(message: unknown, targetOrigin: string, transfer?: unknown[]): void;
}

/** A window message as the listener sees it. */
export interface WindowMessage { origin: string; source: unknown; data: unknown; ports?: readonly PortLike[] }

/** Where window messages arrive: usually the page's own `window`. */
export interface MessageSourceLike {
  addEventListener(type: 'message', listener: (event: WindowMessage) => void): void;
  removeEventListener(type: 'message', listener: (event: WindowMessage) => void): void;
}

/** Why a connection could not be made or a request failed. */
export type HostProtocolErrorCode =
  | 'timeout'
  | 'unsupported-major'
  | 'already-connected'
  | 'malformed-hello'
  | 'closed'
  | 'missing-capability'
  | 'refused'
  | 'bad-origin'
  | 'aborted';

export class HostProtocolError extends Error {
  constructor(readonly code: HostProtocolErrorCode, message: string) {
    super(message);
    this.name = 'HostProtocolError';
  }
}

/** Whether `origin` is exactly an origin (`https://host.example`), never `*`, a path or a trailing slash. */
export function isExactOrigin(origin: string): boolean {
  try { return new URL(origin).origin === origin; } catch { return false; }
}

export function defaultChannel(): ChannelLike {
  const Channel = (globalThis as { MessageChannel?: new () => ChannelLike }).MessageChannel;
  if (!Channel) throw new HostProtocolError('closed', 'MessageChannel is not available in this environment');
  return new Channel();
}

export function defaultWindow(): MessageSourceLike | null {
  const addListener = Reflect.get(globalThis, 'addEventListener');
  const removeListener = Reflect.get(globalThis, 'removeEventListener');
  if (typeof addListener !== 'function' || typeof removeListener !== 'function') return null;
  return {
    addEventListener(type, listener) { Reflect.apply(addListener, globalThis, [type, listener]); },
    removeEventListener(type, listener) { Reflect.apply(removeListener, globalThis, [type, listener]); },
  };
}
