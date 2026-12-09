/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

/**
 * The Settings dialog (#5857, `components/viewer/settings/`): its chrome,
 * section names and each section's own labels. The SpaceMouse controls in
 * Display come from `spaceMousePanel.*` in `misc-panels-a.en.ts`, which owns
 * that component. The openers' labels (ribbon and palette) live
 * in their own catalogues.
 */
export const settingsEn = {
  'settings.title': 'Settings',
  'settings.description': 'Saved in this browser.',
  'settings.sections.general': 'General',
  'settings.sections.display': 'Display',
  'settings.sections.performance': 'Performance',
  'settings.sections.privacy': 'Privacy',
  'settings.sections.collaboration': 'Collaboration',
  'settings.sections.feature-flags': 'Feature Flags',

  'settings.featureFlags.ociRegistry': 'OCI Registry',
  'settings.featureFlags.ociRegistryHint': 'Open and publish IFC versions through OCI file stores in Cloud storage, and open registry links.',
  'settings.featureFlags.saveFailed': 'Could not save the feature flag in this browser.',

  'settings.general.appearanceTitle': 'Appearance',
  'settings.general.theme': 'Theme',
  'settings.general.themeSystem': 'System',
  'settings.general.themeLight': 'Light',
  'settings.general.themeDark': 'Dark',
  'settings.general.language': 'Language',
  'settings.general.languageAuto': 'Auto (browser language)',
  'settings.general.languageFailed': 'That language could not be loaded; the previous one is kept.',
  'settings.general.helpersTitle': 'Helpers',
  'settings.general.hoverTooltips': 'Hover tooltips',
  'settings.general.hoverTooltipsHint': 'Show an element’s name and class under the pointer.',
  'settings.general.quantitiesTitle': 'Quantities',
  'settings.general.updateEditedQuantities': 'Update quantities of edited elements',
  'settings.general.updateEditedQuantitiesHint': 'After you change the shape of a loaded wall, slab, roof, column or beam, recompute its base quantities from the new geometry. Off: they stay as the file wrote them.',

  'settings.display.navigationTitle': 'Navigation',
  'settings.display.navigationPreset': 'Pointer and wheel controls',
  'settings.display.preset.default': 'Default',
  'settings.display.preset.navisworks': 'Navisworks-like',
  'settings.display.preset.trackpad': 'Trackpad',
  'settings.display.presetHint.default': 'Wheel zooms; horizontal wheel movement pans.',
  'settings.display.presetHint.navisworks': 'Shift + middle drag orbits; wheel zooms.',
  'settings.display.presetHint.trackpad': 'Two-finger scroll pans; pinch or Ctrl + wheel zooms.',
  'settings.display.wheelZoomSpeed': 'Wheel zoom speed',
  'settings.display.wheelZoomSpeed.slow': 'Slow',
  'settings.display.wheelZoomSpeed.normal': 'Normal',
  'settings.display.wheelZoomSpeed.fast': 'Fast',
  'settings.display.wheelZoomSpeedHint': 'How far one wheel notch or trackpad scroll zooms in the 3D view, drawings and plans.',
  'settings.display.spaceMouseTitle': 'SpaceMouse',
  'settings.display.performanceTitle': 'Performance',
  'settings.display.performanceStats': 'Show performance stats',
  'settings.display.performanceStatsHint': 'Show FPS, memory use and triangle count in the status bar.',

  'settings.performance.overridesTitle': 'Sticky geometry overrides',
  'settings.performance.overridesHint': 'These values affect the next model load. Reset returns to automatic selection.',
  'settings.performance.noOverrides': 'No overrides are active.',
  'settings.performance.geometryTier': 'Geometry detail',
  'settings.performance.geometryWorkers': 'Geometry workers',
  'settings.performance.tierIgnoredInExact': 'Low detail is ignored in Exact mode.',
  'settings.performance.workersMayClamp': 'Changes apply on the next model load. The engine may lower this count to fit memory.',
  'settings.performance.sourceUrl': 'From this URL',
  'settings.performance.sourceSaved': 'Saved in this browser',
  'settings.performance.reset': 'Reset',
  'settings.performance.resetNamed': 'Reset {name}',

  'settings.privacy.analyticsTitle': 'Product analytics',
  'settings.privacy.analyticsDisclosure': 'The hosted viewer sends anonymous usage and error events to PostHog, such as the command used, model schema, counts and build version, and counts page views with Vercel Web Analytics. Neither starts before the first-visit notice. There is no session recording (no screen or replay capture).',
  'settings.privacy.analyticsExclusions': 'Model content, file names, GlobalIds, property values, chat text and API keys are never included.',
  'settings.privacy.analyticsOptOut': 'Opt out of product analytics',
  'settings.privacy.analyticsOptOutHint': 'Stops usage events, error events and page-view counts from this browser at once. From the next page load, the analytics scripts are not loaded at all.',
  'settings.privacy.learnMore': 'Read the privacy guide',
  'settings.privacy.toastDisclosure': 'IFClite stores an action log on your device. The hosted viewer also sends anonymous product analytics unless you opt out in Privacy settings.',
  'settings.privacy.toastDisclosureStandalone': 'This page sends anonymous product analytics. To opt out, open Settings → Privacy in the IFClite viewer; the privacy guide explains what is sent.',
  'settings.privacy.toastAction': 'Privacy settings',
  'settings.collaboration.identityTitle': 'Your identity',
  'settings.collaboration.displayName': 'Display name',
  'settings.collaboration.displayNameHint': 'Shown to other people in a shared session.',
  'settings.collaboration.saveName': 'Save name',
  'settings.collaboration.emptyName': 'Enter a display name.',
} as const satisfies Record<string, TranslationValue>;
