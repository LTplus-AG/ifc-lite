/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export const DEFAULT_COLD_AB_GPU_ARGS: readonly string[];
export function coldAbBrowserArgs(env: Record<string, string | undefined>): string[];

import type { Browser, BrowserContext, BrowserType, CDPSession, LaunchOptions } from '@playwright/test';

export function coldAbViewerOrigin(port: number, override: string | null): string;
export function openColdAbBrowser(
  chromium: Pick<BrowserType, 'launch' | 'connectOverCDP'>,
  launchOptions: LaunchOptions,
  cdpUrl: string | null,
  timeout: number,
): Promise<Browser>;
export function openColdAbContext(
  browser: Pick<Browser, 'newContext'>,
  timeout: number,
  race: <T>(promise: Promise<T>, timeout: number, label: string) => Promise<T>,
  closeContext: (context: BrowserContext, timeout: number) => Promise<string | null>,
): Promise<BrowserContext>;
export function isHardwareColdAbAdapter(adapter: {
  renderer?: { vendor?: string; architecture?: string } | null;
  fallback: boolean | null;
  architecture: string;
  vendor?: string;
  device?: string;
  description?: string;
} | null): boolean;

export function setColdAbCdpFile(session: Pick<CDPSession, 'send'>, path: string): Promise<void>;

export function readColdAbGpuFlags(session: Pick<CDPSession, 'send'>): Promise<string[] | null>;
