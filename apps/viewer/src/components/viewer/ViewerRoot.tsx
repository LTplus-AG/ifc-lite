/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Suspense, type ReactNode } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { HostingAnalytics } from '@/components/HostingAnalytics';
import { DeferredRuntimeProviders } from '@/sdk/DeferredRuntimeProviders';
import { SourceWriteBackHost } from '@/components/sources/SourceWriteBackHost';
import { DeferredSourceHostProvider } from '@/services/sources/DeferredSourceHostProvider';
import type { FileSourceProviderFactory } from '@/services/sources/source-host';
import { StaleDeploymentNotice } from '@/components/StaleDeploymentNotice';
import { LensRuntimeHost } from './LensRuntimeHost';
import { ViewerLayout } from './ViewerLayout';

const ErrorReportHost = lazyChunk(() =>
  import('@/components/error-report/ErrorReportHost').then((m) => ({ default: m.ErrorReportHost })),
);

/**
 * Shared viewer shell root. SDK/extension contexts activate lazily via
 * `DeferredRuntimeProviders` (`ensureViewerRuntime()`); `launchOverlay` is
 * reserved for boot-only handoff overlays (e.g. `RegistryLaunchLoader`) that
 * do not consume `useBim()` or `useExtensionHost()`.
 */
export function ViewerRoot({ sourceProviders, launchOverlay }: { sourceProviders?: readonly FileSourceProviderFactory[]; launchOverlay?: ReactNode }) {
  return <>
    {import.meta.env.VITE_MODEL_REPORTS_ENABLED === 'true' && <Suspense fallback={null}><ErrorReportHost /></Suspense>}
    <DeferredRuntimeProviders>
      <DeferredSourceHostProvider additionalProviders={sourceProviders}>
        {launchOverlay}
        <LensRuntimeHost />
        <SourceWriteBackHost />
        {/* Toasts mount inside ViewportContainer, anchored to the viewport (#5504). */}
        <ViewerLayout />
        <StaleDeploymentNotice />
        <HostingAnalytics />
      </DeferredSourceHostProvider>
    </DeferredRuntimeProviders>
  </>;
}
