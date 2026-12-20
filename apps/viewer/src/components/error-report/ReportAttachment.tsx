/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PublicSharingConsent, ReportSession, UploadInput } from '@ifc-lite/report-contract';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Radio } from '@/components/ui/radio';
import { Textarea } from '@/components/ui/textarea';
import { useTranslation } from '@/i18n';
import type { ReportContext } from '@/lib/error-reports/context';
export interface AttachmentChoice {
  file?: File;
  visibility: 'private' | 'public';
  confidentiality: UploadInput['confidentiality'];
  uploadConsent: boolean;
  publicConfirmed: boolean;
  publicPrivacyConfirmed: boolean;
  publicCopiesConfirmed: boolean;
  accepted: boolean;
  signerName: string;
  signerEmail: string;
  organization: string;
  customMessage: string;
}
export const emptyAttachment: AttachmentChoice = {
  visibility: 'private', confidentiality: 'none', uploadConsent: false, publicConfirmed: false, publicPrivacyConfirmed: false, publicCopiesConfirmed: false,
  accepted: false, signerName: '', signerEmail: '', organization: '', customMessage: '',
};
export function publicConsent(choice: AttachmentChoice): PublicSharingConsent | undefined {
  if (choice.visibility !== 'public' || !choice.publicConfirmed || !choice.publicPrivacyConfirmed || !choice.publicCopiesConfirmed) return;
  return { version: 'public-model-v1', authorityConfirmed: true, redistributionReviewed: true,
    confidentialContentReviewed: true, downloadedCopiesCannotBeRecalled: true, publishDownloadLink: true };
}
export function validPublicFile(file: File, session: ReportSession): boolean {
  const limit = session.storage.publicMaxFileBytes;
  return !!limit && Number.isSafeInteger(limit) && file.size > 0 && file.size <= Math.min(limit, 1024 ** 3) && /\.ifc$/i.test(file.name);
}
export function validAttachment(choice: AttachmentChoice, session: ReportSession): boolean {
  if (!choice.file) return true;
  if (choice.file.size < 1 || choice.file.size > session.limits.maxFileBytes || !/\.(ifc|ifczip|ifcx)$/i.test(choice.file.name)) return false;
  if (choice.confidentiality === 'custom') return choice.visibility === 'private' && choice.customMessage.trim().length > 0;
  if (!choice.uploadConsent || (choice.visibility === 'public' && (!session.storage.publicSharingEnabled || !publicConsent(choice) || !validPublicFile(choice.file, session) || choice.confidentiality !== 'none'))) return false;
  return choice.confidentiality !== 'standard' || (choice.visibility === 'private' && session.agreement.signingEnabled && choice.accepted && !!choice.signerName.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(choice.signerEmail) && !!choice.organization.trim());
}
export function ReportAttachment({ context, session, value, onChange }: { context: ReportContext; session: ReportSession; value: AttachmentChoice; onChange: (next: AttachmentChoice) => void }) {
  const { t } = useTranslation();
  const patch = (next: Partial<AttachmentChoice>) => onChange({ ...value, ...next });
  const chooseFile = (file: File | undefined) => patch({
    file,
    uploadConsent: false,
    publicConfirmed: false,
    publicPrivacyConfirmed: false,
    publicCopiesConfirmed: false,
  });
  return <fieldset className="space-y-3 rounded border p-3">
    <legend>{t('errorReport.attachment')}</legend>
    {context.sourceFile && <Checkbox label={t('errorReport.useSource')} checked={value.file === context.sourceFile} onCheckedChange={checked => chooseFile(checked ? context.sourceFile : undefined)} />}
    <label className="block">{t('errorReport.chooseFile')}<Input className="min-w-0" type="file" accept=".ifc,.ifczip,.ifcx" onChange={event => chooseFile(event.target.files?.[0])} /></label>
    {value.file && (value.file.size < 1 || value.file.size > session.limits.maxFileBytes || !/\.(ifc|ifczip|ifcx)$/i.test(value.file.name)) && <p role="alert">{t('errorReport.invalidFile', { bytes: session.limits.maxFileBytes })}</p>}
    {value.file && <>
      <p className="break-all">{t('errorReport.source', { name: value.file.name, size: value.file.size })}</p>
      <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal" onClick={() => onChange({ ...emptyAttachment })}>{t('errorReport.removeModel')}</Button>
      <label className="block"><Radio name="model-visibility" checked={value.visibility === 'private'} onChange={() => patch({ visibility: 'private', publicConfirmed: false, publicPrivacyConfirmed: false, publicCopiesConfirmed: false })} /> {t('errorReport.private')}</label>
      <label className="block"><Radio name="model-visibility" disabled={!session.storage.publicSharingEnabled} checked={value.visibility === 'public'} onChange={() => patch({ visibility: 'public', confidentiality: 'none', accepted: false, publicConfirmed: false, publicPrivacyConfirmed: false, publicCopiesConfirmed: false })} /> {t('errorReport.public')}</label>
      {!session.storage.publicSharingEnabled && <p>{t('errorReport.publicUnavailable')}</p>}
      <p>{t(value.visibility === 'private' ? 'errorReport.privateHelp' : 'errorReport.publicHelp')}</p>
      {value.visibility === 'public' && <>
        {!validPublicFile(value.file, session) && <p role="alert">{t('errorReport.publicFileLimit')}</p>}
        <Checkbox label={t('errorReport.publicConsent')} checked={value.publicConfirmed} onCheckedChange={checked => patch({ publicConfirmed: checked })} />
        <Checkbox label={t('errorReport.publicPrivacyConsent')} checked={value.publicPrivacyConfirmed} onCheckedChange={checked => patch({ publicPrivacyConfirmed: checked })} />
        <Checkbox label={t('errorReport.publicCopiesConsent')} checked={value.publicCopiesConfirmed} onCheckedChange={checked => patch({ publicCopiesConfirmed: checked })} />
      </>}
      {value.visibility === 'private' && <>
        <label className="block">{t('errorReport.nda')}<select className="block w-full border bg-background" value={value.confidentiality} onChange={event => {
          const confidentiality = event.target.value;
          if (confidentiality === 'none' || confidentiality === 'standard' || confidentiality === 'custom') patch({ confidentiality, accepted: false });
        }}>
          <option value="none">{t('errorReport.noNda')}</option>
          <option value="standard" disabled={!session.agreement.signingEnabled}>{t('errorReport.standardNda')}</option>
          <option value="custom">{t('errorReport.customOption')}</option>
        </select></label>
        {!session.agreement.signingEnabled && <p>{t('errorReport.ndaDisabled')}</p>}
      </>}
      {value.confidentiality === 'standard' && <>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap border p-2">{session.agreement.text}</pre>
        <label className="block">{t('errorReport.signer')}<Input className="bg-background" maxLength={200} autoComplete="name" value={value.signerName} onChange={event => patch({ signerName: event.target.value })} /></label>
        <label className="block">{t('errorReport.email')}<Input className="bg-background" type="email" maxLength={254} autoComplete="email" value={value.signerEmail} onChange={event => patch({ signerEmail: event.target.value })} /></label>
        <label className="block">{t('errorReport.organization')}<Input className="bg-background" maxLength={200} autoComplete="organization" value={value.organization} onChange={event => patch({ organization: event.target.value })} /></label>
        <Checkbox label={t('errorReport.accept')} checked={value.accepted} onCheckedChange={checked => patch({ accepted: checked })} />
      </>}
      {value.confidentiality === 'custom' ? (
        <label className="block">{t('errorReport.customContact')}<Textarea className="bg-background" maxLength={4000} value={value.customMessage} onChange={event => patch({ customMessage: event.target.value })} /></label>
      ) : (
        <Checkbox label={t('errorReport.uploadConsent')} checked={value.uploadConsent} onCheckedChange={checked => patch({ uploadConsent: checked })} />
      )}
      <p>{t('errorReport.hosting', { provider: session.storage.provider, location: session.storage.location })}</p>
      <p>{session.storage.backupDisclosure}</p>
      <p>{t('errorReport.deletion', { days: session.storage.deletionDays })}</p>
      <p>{t('errorReport.retention', { days: session.limits.retentionDays })}</p>
    </>}
  </fieldset>;
}
