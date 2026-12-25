/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The bridge client over a real WebSocket: a flooding peer must see the
 * connection close. A fake socket cannot prove that, because the platform
 * decides which close codes it accepts (#14663).
 */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { BRIDGE_PROTOCOL_VERSION } from '@ifc-lite/mcp/bridge-protocol';
import { BridgeClient } from './client';
import { CALL_LIMITS } from './call-admission';
import type { AgentBridgeStatus } from './state';

const TEXT = 0x81;
const CLOSE = 0x88;

/** One unmasked server frame; the messages here are shorter than 64 KiB. */
function serverFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(4);
  head.writeUInt8(TEXT, 0);
  head.writeUInt8(126, 1);
  head.writeUInt16BE(body.length, 2);
  return body.length < 126 ? Buffer.concat([Buffer.from([TEXT, body.length]), body]) : Buffer.concat([head, body]);
}

/** Calls `onFrame` with the opcode byte and unmasked payload of each client frame. */
function readClientFrames(socket: Duplex, onFrame: (opcode: number, payload: Buffer) => void): void {
  let pending = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const short = pending[1] & 0x7f;
      const lengthBytes = short === 126 ? 2 : short === 127 ? 8 : 0;
      const maskAt = 2 + lengthBytes;
      if (pending.length < maskAt + 4) return;
      const length = lengthBytes === 0 ? short : lengthBytes === 2 ? pending.readUInt16BE(2) : Number(pending.readBigUInt64BE(2));
      const end = maskAt + 4 + length;
      if (pending.length < end) return;
      const mask = pending.subarray(maskAt, maskAt + 4);
      const payload = Buffer.from(pending.subarray(maskAt + 4, end).map((byte, i) => byte ^ mask[i % 4]));
      const opcode = pending[0];
      pending = pending.subarray(end);
      onFrame(opcode, payload);
    }
  });
}

/** Rejects when `event` has not happened within two seconds. */
async function soon<T>(event: Promise<T>, missing: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(missing)), 2_000); });
  try {
    return await Promise.race([event, late]);
  } finally {
    clearTimeout(timer);
  }
}

it('closes the real connection of a peer that floods (#14663)', { timeout: 10_000 }, async (t) => {
  let onClosed: (close: { code: number; reason: string }) => void = () => {};
  const closed = new Promise<{ code: number; reason: string }>((resolve) => { onClosed = resolve; });
  const server = createServer();
  let connection: Duplex | undefined;
  server.on('upgrade', (request, socket) => {
    connection = socket;
    const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let greeted = false;
    readClientFrames(socket, (opcode, payload) => {
      if (opcode === CLOSE) {
        onClosed({ code: payload.readUInt16BE(0), reason: payload.subarray(2).toString() });
      } else if (!greeted) {
        greeted = true;
        socket.write(serverFrame({
          type: 'welcome', protocol: BRIDGE_PROTOCOL_VERSION, sessionId: 's1', permission: 'read-only', readOnlyCeiling: false,
          bridge: { name: 'ifc-lite-mcp', version: 'test' },
        }));
        for (let i = 0; i < 4; i++) socket.write(serverFrame({ type: 'call', sessionId: 's1', id: `c${i}`, name: 'count_entities', arguments: {} }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  let onFlooded: () => void = () => {};
  const flooded = new Promise<void>((resolve) => { onFlooded = resolve; });
  const statuses: AgentBridgeStatus[] = [];
  const client = new BridgeClient({
    port: (server.address() as AddressInfo).port,
    pairingCode: 'abcde-fghjk-mnpqr-stvwx',
    tools: [],
    lifecycle: null,
    limits: { ...CALL_LIMITS, floodMaxCalls: 3 },
    dispatch: async () => ({ text: 'ok', structured: null, isError: false }),
    onStatus: (status) => {
      statuses.push(status);
      if (status.kind === 'disconnected') onFlooded();
    },
  });
  t.after(() => {
    client.disconnect();
    connection?.destroy();
    server.close();
  });
  client.connect();
  await soon(flooded, 'the client never noticed the flood');
  assert.deepEqual(statuses.at(-1), { kind: 'disconnected', reason: 'flooded' });
  assert.deepEqual(await soon(closed, 'the connection is still open'), { code: 4029, reason: 'too many calls' });
});
