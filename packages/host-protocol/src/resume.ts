/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Resuming a connection after the host page reloaded (capability
 * `connection.resume`). Not every browser fires a port's `close` event, so the
 * viewer cannot tell that a host page is gone until the reloaded page's hello
 * replaces the connection; an event posted in that gap went to the dead port.
 *
 * A host opts in with `resume` in its hello: `true` to start, or the
 * {@link ResumePoint} its previous page reached. The viewer then answers with
 * its `stream` and the number of the last event it posted so far (`seq`, its
 * head: where this connection starts), and numbers every event on the port
 * (`seq`, counting on from 1 per stream). A page that reloads before it read
 * any event resumes from that head, so it never gets events from before its
 * own connection. It keeps the last {@link MAX_RESUME_EVENTS} it posted on a port;
 * a hello that resumes the same stream gets those newer than `seq` again,
 * each once, with its own number, right after the viewer's hello. A host that
 * does not opt in sees neither `stream` nor `seq` (a 2.0 host's schema has
 * no place for them).
 */

import { withinCodePoints } from './text.js';

/** The last event a host read: the viewer's stream and that event's number. */
export interface ResumePoint { stream: string; seq: number }

/** How many events the viewer keeps for a resume. */
export const MAX_RESUME_EVENTS = 64;
/** In code points, as JSON Schema's `maxLength` counts. */
export const MAX_STREAM_LENGTH = 128;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A hello's `resume` member: absent (undefined), `true`, a resume point, or null when it is malformed. */
export function readResume(value: unknown): true | ResumePoint | null | undefined {
  if (value === undefined) return undefined;
  if (value === true) return true;
  if (!isRecord(value)) return null;
  const { stream, seq } = value;
  if (typeof stream !== 'string' || stream.length === 0 || !withinCodePoints(stream, MAX_STREAM_LENGTH)) return null;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return null;
  return { stream, seq };
}

/** A random id: a stream, or a connection attempt. */
export function randomId(): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return crypto?.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export interface LoggedEvent { seq: number; type: string; payload: unknown }

/**
 * The viewer's side: its stream, the numbers it gives the events it posts on
 * a port, and the last {@link MAX_RESUME_EVENTS} of them. Shared by the viewer
 * and `fakeViewer`, so both resume the same way.
 */
export function createEventLog(stream: string = randomId()) {
  let last = 0;
  const kept: LoggedEvent[] = [];
  return {
    stream,
    /** The number of the last event recorded; 0 before the first. The next event gets `head + 1`. */
    get head(): number { return last; },
    /**
     * Keep an event the port took, as the number `head + 1`; returns that number. Pass the snapshot that was posted
     * (`structuredClone` of the caller's payload, taken once before posting), so a resend is exactly the event as
     * posted, whatever the caller's object does later. Record only after the post succeeded: a post that failed
     * (or a payload that could not be snapshotted) takes no number and is not kept.
     */
    record(type: string, snapshot: unknown): number {
      last += 1;
      kept.push({ seq: last, type, payload: snapshot });
      if (kept.length > MAX_RESUME_EVENTS) kept.shift();
      return last;
    },
    /** The kept events after `from`, oldest first; none for another stream (the viewer started again since). */
    after(from: ResumePoint): LoggedEvent[] {
      return from.stream === stream ? kept.filter((event) => event.seq > from.seq) : [];
    },
  };
}
export type EventLog = ReturnType<typeof createEventLog>;
