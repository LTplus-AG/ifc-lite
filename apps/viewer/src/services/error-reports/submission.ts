/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { completeReport, forgetReport, rememberReport } from '@/lib/error-reports/pending';
import type { AgreementAcceptanceInput, AgreementReceipt, ModelUpload, PublicSharingConsent, ReportDraftInput, ReportReceipt, UploadInput } from '@ifc-lite/report-contract';
import { isPublicSharingConsent } from '@ifc-lite/report-contract';
import { ReportClient } from './client';
import { uploadModel } from './upload';
import { featureRefusal } from '@/lib/feature-refusals';
import { RefusalError } from '@/lib/refusal';
export interface ReviewedReport {
  draft: ReportDraftInput;
  file?: File;
  confidentiality: UploadInput['confidentiality'];
  publicModelConfirmed: boolean;
  publicSharingConsent?: PublicSharingConsent;
  acceptance?: AgreementAcceptanceInput;
  customNdaMessage?: string;
}
/** Retains one immutable review across transport retries; never creates a second issue. */
export class ReportSubmission {
  receipt?: ReportReceipt;
  agreementReceipt?: AgreementReceipt;
  private upload?: ModelUpload;
  private started = false;
  constructor(readonly reviewed: ReviewedReport, private readonly client: ReportClient, existing?: ReportReceipt) {
    this.receipt = existing; this.upload = existing?.upload;
  }
  async send(signal: AbortSignal, progress: (done: number) => void): Promise<ReportReceipt> {
    const review = this.reviewed;
    if (review.file && review.draft.visibility === 'public' &&
      (review.confidentiality !== 'none' || !review.publicModelConfirmed || !isPublicSharingConsent(review.publicSharingConsent)))
      throw new RefusalError(featureRefusal('report.publicPermissions'));
    this.started = true;
    if (!this.receipt) this.receipt = await this.client.request<ReportReceipt>('/drafts', 'POST', review.draft, signal);
    rememberReport(this.receipt.id);
    const path = `/${encodeURIComponent(this.receipt.id)}`;
    if (review.confidentiality === 'custom' && review.file && this.receipt.customNdaStatus !== 'approved') {
      this.receipt = await this.client.request<ReportReceipt>(`${path}/custom-nda`, 'POST', { message: review.customNdaMessage ?? 'Please contact me to arrange a custom NDA before any model upload.' }, signal);
      if (this.receipt.status !== 'manual_review') throw new RefusalError(featureRefusal('report.nda'));
      return this.receipt;
    }
    if (review.file) {
      if (review.confidentiality === 'standard' && !this.agreementReceipt && !this.receipt.agreementAccepted) {
        if (!review.acceptance) throw new RefusalError(featureRefusal('report.agreement'));
        this.agreementReceipt = await this.client.request<AgreementReceipt>(`${path}/consent`, 'POST', review.acceptance, signal);
        if (this.agreementReceipt.agreementSha256 !== review.acceptance.agreementSha256) throw new RefusalError(featureRefusal('report.agreementDiffers'));
      }
      if (!this.upload) this.upload = await this.client.request<ModelUpload>(`${path}/uploads`, 'POST', {
        name: review.file.name, size: review.file.size, type: 'application/octet-stream',
        confidentiality: review.confidentiality, uploadConsent: true, publicModelConfirmed: review.publicModelConfirmed,
        ...(review.publicSharingConsent ? { publicSharingConsent: review.publicSharingConsent } : {}),
      } satisfies UploadInput, signal);
      await uploadModel(this.client, this.receipt.id, this.upload, review.file, signal, progress);
    }
    this.receipt = await this.client.request<ReportReceipt>(`${path}/submit`, 'POST', { publicModelConfirmed: review.publicModelConfirmed }, signal);
    if (!['submitted', 'published'].includes(this.receipt.status)) throw new RefusalError(featureRefusal('report.notSubmitted'));
    if (this.receipt.status === 'published') completeReport(this.receipt.id);
    return this.receipt;
  }
  async cancel(): Promise<void> {
    // Reconcile a lost create response by its idempotency key before deleting.
    if (this.started && !this.receipt) this.receipt = await this.client.request<ReportReceipt>('/drafts', 'POST', this.reviewed.draft);
    if (this.receipt?.status === 'deleted') { forgetReport(this.receipt.id); return; }
    if (this.receipt && !['submitted', 'published'].includes(this.receipt.status)) {
      await this.client.request(`/${encodeURIComponent(this.receipt.id)}`, 'DELETE');
      forgetReport(this.receipt.id);
    }
  }
}
