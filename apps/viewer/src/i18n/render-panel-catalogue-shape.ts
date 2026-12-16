/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Eager key and parameter metadata for the lazy Render panel catalogue
 * (`catalogues/render-panel.en.ts`, #12386), so contributed locales validate
 * before the panel's chunk loads. Checked against the catalogue in
 * `catalogue-problems.test.ts`.
 */

const RENDER_PANEL_TAILS = new Set(('start stop close status.off status.unavailable status.preparing status.previewing status.rendering status.denoising status.ready status.error '
  + 'live trace liveReady liveQuality '
  + 'quality.title quality.draft quality.standard quality.high quality.final quality.hint '
  + 'look.title look.tone.label look.tone.agx look.tone.aces look.tone.linear look.exposure look.contrast look.saturation look.vignette look.bloom look.bloomHint '
  + 'light.title light.environment light.sky light.hdri light.hdriNone light.hdriUpload light.hdriReplace light.hdriClear light.hdriTooLarge light.hdriNotRadiance light.hdriFailed '
  + 'light.intensity light.rotation light.sun light.sunLighting light.sunLightingHint light.sunManual light.elevation light.azimuth light.sunClamped '
  + 'scene.title scene.background.label scene.background.viewer scene.background.sky scene.background.transparent scene.ground scene.groundHint '
  + 'camera.title camera.dof camera.dofHint camera.fStop camera.focus camera.focusTarget camera.focusTargetHint camera.focusManual camera.focusDistance '
  + 'camera.focusPick camera.focusPickHint camera.focusPickMiss camera.focusPickPerspective camera.focusPickSelect camera.focusPickLoading '
  + 'resetValue resetAll').split(' '));
const RENDER_PANEL_PARAMETERS: Record<string, readonly string[]> = {
  'status.rendering': ['samples', 'total'],
  'quality.hint': ['bounces', 'samples'],
  'light.hdriTooLarge': ['size'],
  resetValue: ['setting'],
};

// The AI workspace has no interpolation parameters. Keep its prose in the Render chunk.
const IFC_RENDER_TAILS = new Set(('local aiGenerate results capture consent importResult imported retakeRequired importHelp capturedView '
  + 'noCapturedView pathTraced viewport orthographic perspective retake useViewport useLocalRender currentView '
  + 'moreContext frameSelection includeSelectionAsAFinish selectionGuide checkTheCropGroundContact '
  + 'describeYourRefinement sceneBrief aQuietHarbourWarmTimber lighting keepResult matchView goldenHour '
  + 'overcast blueHour environment keepSite promenade timberPier interior materialPickFailed modelMaterialCues '
  + 'finishStudy keepVisibleMaterials reference remove usePhotoFor styleOnly siteInspiration '
  + 'yourReferencePhotoOptional cancelledGoogleMayStillBill cannotCompleteThisAction image download '
  + 'downloadTheNumberedImagesAbove copied copyBrief openGemini geminiApiKeyThisTab clear getAKey googlePricing '
  + 'useARestrictedKeyOn developerCredits deleteThisVersionOnly deleteThisVersionAndAll '
  + 'clearAllSavedIfcrenderImages delete favorites previous next clearSavedImages couldNotReadSavedImages '
  + 'couldNotUpdateBrowserStorage noFavoritesYet yourAiConceptsWillAppear aiConcept refinement parentVersion '
  + 'favorite saveLocally refine newVariation restoreCamera prompt discardFromSession deleteVersion '
  + 'deleteBranch source sideBySide wipe aspectRatiosDifferUseSide sourceOnTheLeftCheck '
  + 'couldNotExportComparison localSaveFailedDownloadThe generatingWithGoogle preparingImage compose gallery '
  + 'aiConceptImagesCanChange cancel worldImageryStaysOutOf exitWorldToCompose returnToWorld '
  + 'refiningAPreviousResult useSourceOnly backToModel reviewInputs editShot generationMethod geminiAppManual '
  + 'model resolution images saveInputsAndResultsIn theSelectionOrViewChanged theViewChangedUseThe '
  + 'googleErrorZero googleErrorDay googleErrorRate googleErrorQuota googleErrorLimit googleErrorBilling '
  + 'googleErrorKey googleErrorAccess googleErrorModel googleErrorInput googleErrorBusy googleErrorUnknown '
  + 'googleErrorInvalid googleErrorEmpty googleErrorBlocked googleErrorSecret projectLimits copyImage copyFailed '
  + 'shareInputs shareHelp shareFailed oneImage fullPrompt collapsePrompt limitDetails changeKey keyHelp '
  + 'sendTheImagesAndBrief generate paidRequest paidRequests reopenTheOriginalModelSession').split(' '));

export function renderPanelMessageParameters(key: string): readonly string[] | null {
  if (key === 'ifcrender.waitTime') return ['time'];
  if (key.startsWith('ifcrender.')) return IFC_RENDER_TAILS.has(key.slice('ifcrender.'.length)) ? [] : null;
  if (!key.startsWith('renderPanel.')) return null;
  const tail = key.slice('renderPanel.'.length);
  return RENDER_PANEL_TAILS.has(tail) ? RENDER_PANEL_PARAMETERS[tail] ?? [] : null;
}
