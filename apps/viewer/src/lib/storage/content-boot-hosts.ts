/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exhaustive compile-time map of every user-content library's initialize and
 * refresh hooks. Loaded lazily when cross-tab legacy storage preservation needs
 * to refresh a specific kind; individual feature libraries otherwise
 * self-initialize when their own module loads.
 */

import { assistantLibrary } from '../assistant/library.js';
import { clashGroupLibrary } from '../clash/group-workspace.js';
import { idsStudioDraftLibrary } from '../ids-studio/draft-library.js';
import { bcfDraftLibrary } from '../bcf-drafts/draft-library.js';
import { bcfOutboxLibrary, initializeBcfOutbox } from '../bcf-publication/outbox-store.js';
import { modelChangeLibrary } from '../actions/receipts.js';
import { clashGroupApplicationLibrary } from '../clash/group-applications.js';
import { reviewWorkspaceLibrary } from '../review/workspace.js';
import { semanticReviewLibrary } from '../semantic/assist/library.js';
import { assistantRecipeLibrary } from '../assistant/reuse/recipe-library.js';
import { assistantPreferencesLibrary } from '../assistant/reuse/preferences.js';
import { analysisRunLibrary } from '../compare/saved-analysis-runs.js';
import { useViewerStore } from '../../store/index.js';
import type { ContentKind } from './content-kinds.js';

/** Adding an artifact kind must provide native initialization and refresh at compile time. */
export function contentHosts() {
  const state = useViewerStore.getState();
  return {
    assistant: { initialize: assistantLibrary.initialize, refresh: assistantLibrary.refresh },
    clashGroups: { initialize: clashGroupLibrary.initialize, refresh: clashGroupLibrary.refresh },
    idsStudioDrafts: { initialize: idsStudioDraftLibrary.initialize, refresh: idsStudioDraftLibrary.refresh },
    bcfDrafts: { initialize: bcfDraftLibrary.initialize, refresh: bcfDraftLibrary.refresh },
    bcfOutbox: { initialize: initializeBcfOutbox, refresh: bcfOutboxLibrary.refresh },
    modelChanges: { initialize: modelChangeLibrary.initialize, refresh: modelChangeLibrary.refresh },
    clashGroupApplications: { initialize: clashGroupApplicationLibrary.initialize, refresh: clashGroupApplicationLibrary.refresh },
    reviewWorkspaces: { initialize: reviewWorkspaceLibrary.initialize, refresh: reviewWorkspaceLibrary.refresh },
    semanticReviews: { initialize: semanticReviewLibrary.initialize, refresh: semanticReviewLibrary.refresh },
    assistantRecipes: { initialize: assistantRecipeLibrary.initialize, refresh: assistantRecipeLibrary.refresh },
    assistantPreferences: { initialize: assistantPreferencesLibrary.initialize, refresh: assistantPreferencesLibrary.refresh },
    analysisRuns: { initialize: analysisRunLibrary.initialize, refresh: analysisRunLibrary.refresh },
    document: { initialize: state.initializeDocuments, refresh: state.refreshDocuments },
    validation: { initialize: state.initializeValidationReports, refresh: state.refreshValidationReports },
    comparison: { initialize: state.initializeSavedComparisons, refresh: state.refreshSavedComparisons },
    clashReports: { initialize: state.initializeSavedClashReports, refresh: state.refreshSavedClashReports },
  } satisfies Record<ContentKind, { initialize: () => Promise<unknown>; refresh: () => Promise<unknown> }>;
}
