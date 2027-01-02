/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the user reads for a site-context issue (#14777). `message` is English:
 * it is written into the context file, which must not depend on the language.
 * An issue the viewer raises after the file was read carries `refusals`; one
 * that comes out of the file is worded by its code. The rest are the words of
 * a package or a data provider and stay as they are.
 */

import type { SiteContextIssue } from '@ifc-lite/site-context';
import { getLocale } from '@/i18n';
import { featureRefusal } from '../feature-refusals';
import { shownRefusal, type Refusal, type Translate } from '../refusal';
import { issueText } from './issue-messages';
import { BUILDING_HEIGHTS_NOT_MEASURED, FOOTPRINT_GROUND_UNAVAILABLE, FOOTPRINT_PREVIEW_UNPLACED, FOOTPRINT_SOURCE_HEIGHTS_EMPTY, NYC_BUILDINGS_FALLBACK } from './site-context-issue-codes';

export interface ViewerSiteIssue extends SiteContextIssue { refusals?: readonly Refusal[] }

/** An issue the viewer raises itself. Several reasons are shown one after the other. */
export const viewerIssue = (code: string, severity: SiteContextIssue['severity'], ...refusals: Refusal[]): ViewerSiteIssue =>
  ({ code, severity, message: refusals.map(refusal => refusal.reason).join(' '), refusals });

/** The counts come out of the message, which `creditMeasuredHeights` of the package writes. */
function heightsMeasured(message: string): Refusal | null {
  const [, name, measured, estimated] = /\((.+)\): (\d+)\. .*: (\d+)\.$/.exec(message) ?? [];
  return name ? featureRefusal('site.heightsMeasured', { name, measured, estimated }) : null;
}

/** What follows the first colon: the names of the tiles and the answer of the server, which stay as they are. */
const cause = (message: string) => ({ reason: /: (.*)$/s.exec(message)?.[1] ?? message });

function byCode({ code, count, message }: SiteContextIssue): Refusal | null {
  switch (code) {
    case 'context-subject-ambiguous': return featureRefusal('site.subjectAmbiguous');
    case 'elevation-provider-fallback': return featureRefusal('site.elevationFallback');
    case NYC_BUILDINGS_FALLBACK: return featureRefusal('site.nycBuildingsFallback');
    case 'building-heights-measured': return heightsMeasured(message);
    case 'building-heights-surface-gaps': return featureRefusal('site.heightsSurfaceGaps', cause(message));
    case BUILDING_HEIGHTS_NOT_MEASURED: return featureRefusal('site.heightsNotMeasured', cause(message));
    case 'england-terrain-2m': return featureRefusal('site.englandTwoMetres');
    case FOOTPRINT_GROUND_UNAVAILABLE: return count === undefined ? featureRefusal('site.groundMissingEmpty') : featureRefusal('site.groundMissing', { count });
    case FOOTPRINT_PREVIEW_UNPLACED:
    case FOOTPRINT_SOURCE_HEIGHTS_EMPTY: return count === undefined ? null : featureRefusal('site.unplaced', { count });
    default: return null;
  }
}

export function shownIssue(issue: ViewerSiteIssue, t: Translate): string {
  // The English message can say more than its code does, such as the provider's own error.
  if (getLocale() === 'en') return issue.message;
  if (issue.refusals) {
    return issue.refusals.map(refusal => (refusal.message ? shownRefusal(refusal, t) : issueText(refusal.reason, t))).join(' ');
  }
  const matched = byCode(issue);
  return matched ? shownRefusal(matched, t) : issueText(issue.message, t);
}
