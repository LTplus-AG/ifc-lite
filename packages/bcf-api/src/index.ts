/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/bcf-api — REST client for buildingSMART BCF API (OpenCDE)
 * servers. Connects to a BCF server, authenticates via OAuth2, and pulls
 * projects, topics, comments and viewpoints into the `@ifc-lite/bcf`
 * in-memory model.
 */

export { BcfApiClient, normalizeBcfBaseUrl } from './client.js';
export type { BcfApiClientOptions, BcfRequestOptions, TopicQueryOptions } from './client.js';
export { topicToApiWrite, viewpointToApi } from './write-mapping.js';

// bcfBaseUrlCandidates and resolveBcfBaseUrl stay module-local: the
// candidate list and probe order are implementation details of the two
// entry points below, not a public contract.
export { discoverBcfService, negotiateBcfVersion, resolveBcfService, resolveBcfServiceBaseUrl } from './discovery.js';
export type {
  BcfServiceDiscovery,
  BcfServiceResolution,
  DiscoverBcfServiceOptions,
  NegotiateBcfVersionOptions,
} from './discovery.js';

export {
  exchangeAuthorizationCode,
  refreshAccessToken,
  registerBcfClient,
  requestClientCredentialsToken,
  requestPasswordToken,
} from './auth.js';
export type {
  AuthorizationCodeGrantOptions,
  ClientCredentialsGrantOptions,
  PasswordGrantOptions,
  RefreshGrantOptions,
  RegisterClientOptions,
  RegisteredClient,
} from './auth.js';

export { BcfApiError, BcfAuthenticationError } from './errors.js';

export { fetchProjectAsBCF } from './sync.js';
export type { BcfProjectFetchResult, BcfSyncProgress, FetchProjectOptions } from './sync.js';

export type {
  BcfApiVersion,
  BcfAuthInfo,
  BcfClippingPlaneDto,
  BcfColoringDto,
  BcfColoringResponse,
  BcfCommentDto,
  BcfCommentWriteDto,
  BcfComponentDto,
  BcfComponentsDto,
  BcfCurrentUser,
  BcfExtensionsDto,
  BcfLineDto,
  BcfOrthogonalCameraDto,
  BcfPerspectiveCameraDto,
  BcfPointDto,
  BcfProjectDto,
  BcfSelectionResponse,
  BcfTokenProvider,
  BcfTokenResponse,
  BcfTopicDto,
  BcfTopicWriteDto,
  BcfViewpointDto,
  BcfViewSetupHintsDto,
  BcfVisibilityDto,
  BcfVisibilityResponse,
  FetchLike,
} from './types.js';
