/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// <reference types="vite/client" />
/// <reference types="unplugin-icons/types/react" />

interface ImportMetaEnv {
  /** Google Maps key for photorealistic tiles in the 3D World. Public in the built page: limit it to the site's address and set daily limits. Unset, they are not offered. */
  readonly VITE_GOOGLE_MAPS_KEY?: string;
  /** Elevation relay route prefix (same origin: /api/context/elevation), or `planetary-computer`. Unset, the browser reads public Mapterhorn tiles with Planetary Computer Copernicus fallback. */
  readonly VITE_ELEVATION_SERVICE_URL?: string;
  /** Prepared footprint route (same origin: /api/context/footprints). Unset, the browser reads public Overture GeoParquet data directly. */
  readonly VITE_FOOTPRINT_SERVICE_URL?: string;
  /**
   * Same-origin URL of this deployment's `ViewerRuntimeConfig`. Set = the
   * build loads `main-hosted.tsx`, which fetches it before mounting and
   * refuses to start without it.
   */
  readonly VITE_VIEWER_CONFIG_URL?: string;
  /** Enable OCI file stores and the local registry demo's development proxy. */
  readonly VITE_REGISTRY_ADDRESS?: string;
  /** Enable reviewed model reports only after the report service is deployed and qualified. */
  readonly VITE_MODEL_REPORTS_ENABLED?: string;
  /** Gaussian capture admission (#8568): unset = committed default, 'disabled' = kill switch, 'internal-unqualified' = presenter build. */
  readonly VITE_GAUSSIAN_SPLATS?: string;
  /** ArcGIS Location Platform key for sharp satellite images in the 3D World. Public in the built page: limit it to the site's address. Unset, the street map is shown close up. */
  readonly VITE_ARCGIS_API_KEY?: string;
  /** Same-origin cookie-backed Dropbox and Microsoft cloud sign-in. */
  readonly VITE_CLOUD_HOSTED?: string;
  /** 'false' removes the BIMcollab Documents source (it needs the /api/bimcollab relay). */
  readonly VITE_SOURCE_BIMCOLLAB?: string;
  /**
   * buildagil OAuth client id. Set = the buildagil source is offered; the
   * /api/buildagil relay needs the same id as server-only BUILDAGIL_CLIENT_ID.
   */
  readonly VITE_BUILDAGIL_CLIENT_ID?: string;
  readonly VITE_AUTODESK_CLIENT_ID?: string;
  readonly VITE_AUTODESK_HOSTED?: string;
  /** Server URL for IFC processing (also used by superset integration) */
  readonly VITE_IFC_SERVER_URL?: string;
  /** Alternative server URL env var */
  readonly VITE_SERVER_URL?: string;
  /** Set to 'true' to route IFC loading through server instead of client-side WASM */
  readonly VITE_USE_SERVER?: string;
  /** Comma-separated free-tier model IDs */
  readonly VITE_LLM_FREE_MODELS?: string;
  /** Comma-separated model IDs that support image inputs */
  readonly VITE_LLM_IMAGE_MODELS?: string;
  /** Comma-separated model IDs that support file attachment context */
  readonly VITE_LLM_FILE_ATTACHMENT_MODELS?: string;
  /** PostHog project API key — analytics are disabled when unset */
  readonly VITE_POSTHOG_KEY?: string;
  /** PostHog ingestion host — analytics are disabled when unset */
  readonly VITE_POSTHOG_HOST?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// Build-time constants injected by Vite define
declare const __APP_VERSION__: string;
declare const __BUILD_SHA__: string;
declare const __BUILD_DATE__: string;
declare const __RELEASE_HISTORY__: Array<{
  name: string;
  releases: Array<{
    version: string;
    highlights: Array<{ type: 'feature' | 'fix' | 'perf'; text: string }>;
  }>;
}>;
declare const __PACKAGE_VERSIONS__: Array<{ name: string; version: string }>;
