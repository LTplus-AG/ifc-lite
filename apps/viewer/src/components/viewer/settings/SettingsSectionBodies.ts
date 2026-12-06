/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { GeneralSection } from './GeneralSection';
import { DisplaySection } from './DisplaySection';
import { PerformanceSection } from './PerformanceSection';
import { PrivacyPanel } from '@/components/extensions/PrivacyPanel';
import { CollaborationSection } from './CollaborationSection';
import { FeatureFlagsSection } from './FeatureFlagsSection';

export const settingsSectionBodies = {
  general: GeneralSection,
  display: DisplaySection,
  performance: PerformanceSection,
  privacy: PrivacyPanel,
  collaboration: CollaborationSection,
  'feature-flags': FeatureFlagsSection,
};
