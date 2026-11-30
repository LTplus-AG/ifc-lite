/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The versioned contract between the ifc-lite viewer and the app that embeds
 * it or the panel it loads: message types, protocol versions, capabilities
 * and the handshake. JSON Schemas are in `@ifc-lite/host-protocol/schema`,
 * test helpers in `@ifc-lite/host-protocol/testing`. Dependency-free.
 */

export * from './view.js';
export * from './clash.js';
export * from './messages.js';
export { readRequest, REQUEST_PAYLOAD_CHECKS, type ReadRequest } from './requests.js';
export * from './v1.js';
export * from './v2.js';
export * from './version.js';
export { codePointLength, withinCodePoints } from './text.js';
export { connectViewer, type AbortSignalLike, type ConnectViewerOptions, type EmbedderOptions, type PanelOptions } from './connect.js';
export type { ViewerConnection } from './connection.js';
export {
  HostProtocolError, isExactOrigin,
  type ChannelLike, type HostProtocolErrorCode, type MessageSourceLike, type PortLike, type WindowLike, type WindowMessage,
} from './transport.js';
export { createEventLog, MAX_RESUME_EVENTS, MAX_STREAM_LENGTH, readResume, type EventLog, type LoggedEvent, type ResumePoint } from './resume.js';
