/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { createDocumentUploadGate } from '@/lib/llm/document-upload';
import { MAX_ATTACHMENTS_PER_MESSAGE } from './attachment-admission';
import {
  MAX_INLINE_IMAGE_DATA_URL_CHARS,
  MAX_TEXT_ATTACHMENT_BYTES,
  processChatAttachmentFiles,
} from './chatAttachments';

function resetChatAttachmentState() {
  useViewerStore.setState({
    chatAttachments: [],
    chatError: null,
  });
}

describe('processChatAttachmentFiles', () => {
  beforeEach(() => {
    resetChatAttachmentState();
  });

  it('parses CSV attachments into columns and rows while keeping raw text', async () => {
    const gate = createDocumentUploadGate();
    const errors: Array<string | null> = [];
    const csv = new File(['Name,Area\nWall A,12.5\nWall B,18.0\n'], 'walls.csv', { type: 'text/csv' });

    await processChatAttachmentFiles([csv], {
      activeModel: 'claude-opus-5-5',
      documentUploads: gate,
      addAttachment: (attachment) => useViewerStore.getState().addChatAttachment(attachment),
      setChatError: (msg) => { errors.push(msg); useViewerStore.getState().setChatError(msg); },
    });

    const attachments = useViewerStore.getState().chatAttachments;
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0].name, 'walls.csv');
    assert.deepEqual(attachments[0].csvColumns, ['Name', 'Area']);
    assert.equal(attachments[0].csvData?.length, 2);
    assert.equal(attachments[0].csvData?.[0]?.Name, 'Wall A');
    assert.deepEqual(errors, []);
  });

  it('registers binary spreadsheets as metadata-only attachments and skips unsupported extensions', async () => {
    const gate = createDocumentUploadGate();
    const xlsx = new File([new Uint8Array(2048)], 'schedule.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const ignored = new File(['binary'], 'installer.exe', { type: 'application/octet-stream' });

    await processChatAttachmentFiles([xlsx, ignored], {
      activeModel: 'claude-opus-5-5',
      documentUploads: gate,
      addAttachment: (attachment) => useViewerStore.getState().addChatAttachment(attachment),
      setChatError: (msg) => useViewerStore.getState().setChatError(msg),
    });

    const attachments = useViewerStore.getState().chatAttachments;
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0].name, 'schedule.xlsx');
    assert.equal(attachments[0].isSpreadsheetBinary, true);
    assert.match(attachments[0].textContent ?? '', /Export to CSV/);
  });

  it('rejects images on text-only models and admits compressed images on image-capable models', async () => {
    const gate = createDocumentUploadGate();
    const png = new File([new Uint8Array(32)], 'plan.png', { type: 'image/png' });

    await processChatAttachmentFiles([png], {
      activeModel: 'gpt-5.3-codex',
      documentUploads: gate,
      addAttachment: (attachment) => useViewerStore.getState().addChatAttachment(attachment),
      setChatError: (msg) => useViewerStore.getState().setChatError(msg),
      compressImage: async () => 'data:image/jpeg;base64,AAAA',
    });

    assert.equal(useViewerStore.getState().chatAttachments.length, 0);
    assert.match(useViewerStore.getState().chatError ?? '', /does not support image input/);

    resetChatAttachmentState();
    await processChatAttachmentFiles([png], {
      activeModel: 'claude-opus-5-5',
      documentUploads: gate,
      addAttachment: (attachment) => useViewerStore.getState().addChatAttachment(attachment),
      setChatError: (msg) => useViewerStore.getState().setChatError(msg),
      compressImage: async () => 'data:image/jpeg;base64,AAAA',
    });

    const attachments = useViewerStore.getState().chatAttachments;
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0].isImage, true);
    assert.equal(attachments[0].imageBase64, 'data:image/jpeg;base64,AAAA');
    assert.equal(useViewerStore.getState().chatError, null);
  });

  it('rejects oversized text files and oversized compressed images', async () => {
    const gate = createDocumentUploadGate();
    const hugeTxt = new File(['x'.repeat(MAX_TEXT_ATTACHMENT_BYTES + 1)], 'huge.txt', { type: 'text/plain' });

    await processChatAttachmentFiles([hugeTxt], {
      activeModel: 'claude-opus-5-5',
      documentUploads: gate,
      addAttachment: (attachment) => useViewerStore.getState().addChatAttachment(attachment),
      setChatError: (msg) => useViewerStore.getState().setChatError(msg),
    });

    assert.equal(useViewerStore.getState().chatAttachments.length, 0);
    assert.match(useViewerStore.getState().chatError ?? '', /Text attachments must be smaller than/);

    resetChatAttachmentState();
    const img = new File([new Uint8Array(64)], 'dense.png', { type: 'image/png' });
    await processChatAttachmentFiles([img], {
      activeModel: 'claude-opus-5-5',
      documentUploads: gate,
      addAttachment: (attachment) => useViewerStore.getState().addChatAttachment(attachment),
      setChatError: (msg) => useViewerStore.getState().setChatError(msg),
      compressImage: async () => `data:image/jpeg;base64,${'A'.repeat(MAX_INLINE_IMAGE_DATA_URL_CHARS)}`,
    });

    assert.equal(useViewerStore.getState().chatAttachments.length, 0);
    assert.match(useViewerStore.getState().chatError ?? '', /still too large after compression/);
  });

  it('enforces MAX_ATTACHMENTS_PER_MESSAGE and stops admitting after batch cancellation', async () => {
    const gate = createDocumentUploadGate();
    const files = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE + 2 }, (_, index) => (
      new File([`note ${index}`], `note-${index}.txt`, { type: 'text/plain' })
    ));

    await processChatAttachmentFiles(files, {
      activeModel: 'claude-opus-5-5',
      documentUploads: gate,
      addAttachment: (attachment) => useViewerStore.getState().addChatAttachment(attachment),
      setChatError: (msg) => useViewerStore.getState().setChatError(msg),
    });

    assert.equal(useViewerStore.getState().chatAttachments.length, MAX_ATTACHMENTS_PER_MESSAGE);
    assert.match(useViewerStore.getState().chatError ?? '', /attach up to/);

    resetChatAttachmentState();
    const img = new File([new Uint8Array(16)], 'cancel-me.png', { type: 'image/png' });
    await processChatAttachmentFiles([img], {
      activeModel: 'claude-opus-5-5',
      documentUploads: gate,
      addAttachment: (attachment) => useViewerStore.getState().addChatAttachment(attachment),
      setChatError: (msg) => useViewerStore.getState().setChatError(msg),
      compressImage: async () => {
        gate.cancel();
        return 'data:image/jpeg;base64,BBBB';
      },
    });

    assert.equal(useViewerStore.getState().chatAttachments.length, 0);
  });
});
