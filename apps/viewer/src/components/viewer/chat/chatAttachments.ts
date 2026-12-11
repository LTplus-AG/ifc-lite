/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from 'react';
import { useViewerStore } from '@/store';
import { getModelById } from '@/lib/llm/models';
import { parseCSV } from '@/lib/llm/context-builder';
import { MAX_PDF_ATTACHMENT_BYTES } from '@/lib/llm/document-text';
import { attachPdfDocument, createDocumentUploadGate, shouldContinueDocumentUploadBatch } from '@/lib/llm/document-upload';
import type { FileAttachment } from '@/lib/llm/types';
import { attachmentAdmission, MAX_ATTACHMENTS_PER_MESSAGE } from './attachment-admission';
import { createAttachmentId, imageFileToCompressedBase64 } from './chatPanelHelpers';

export const MAX_INLINE_IMAGE_DATA_URL_CHARS = 1_200_000;
export const MAX_TEXT_ATTACHMENT_BYTES = 512_000;
export const MAX_IMAGE_ATTACHMENT_BYTES = 8_000_000;

export interface ProcessChatAttachmentFilesOptions {
  activeModel: string;
  documentUploads: ReturnType<typeof createDocumentUploadGate>;
  addAttachment: (attachment: FileAttachment) => void;
  setChatError: (message: string | null) => void;
  compressImage?: (file: File) => Promise<string>;
}

export async function processChatAttachmentFiles(
  files: FileList | File[],
  {
    activeModel,
    documentUploads,
    addAttachment,
    setChatError,
    compressImage = imageFileToCompressedBase64,
  }: ProcessChatAttachmentFilesOptions,
): Promise<void> {
  const model = getModelById(activeModel);
  const supportsImages = model?.supportsImages ?? false;
  const supportsFileAttachments = model?.supportsFileAttachments ?? true;
  const documentBatch = documentUploads.begin();
  const acceptAttachment = attachmentAdmission(documentBatch.current, addAttachment, setChatError);

  for (const file of Array.from(files)) {
    if (!documentBatch.current()) break;
    if (useViewerStore.getState().chatAttachments.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
      setChatError(`You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files per message.`);
      break;
    }
    try {
      if (file.type.startsWith('image/')) {
        if (!supportsImages) {
          setChatError('Selected model does not support image input. Switch model to attach images.');
          continue;
        }
        if (file.size > MAX_IMAGE_ATTACHMENT_BYTES) {
          setChatError(`Image attachments must be smaller than ${Math.round(MAX_IMAGE_ATTACHMENT_BYTES / 1_000_000)} MB.`);
          continue;
        }
        const base64 = await compressImage(file);
        if (base64.length > MAX_INLINE_IMAGE_DATA_URL_CHARS) {
          setChatError('Image attachment is still too large after compression. Please use a smaller image.');
          continue;
        }
        const attachment: FileAttachment = {
          id: createAttachmentId(),
          name: file.name,
          type: 'image/jpeg',
          size: Math.round((base64.length * 3) / 4),
          imageBase64: base64,
          isImage: true,
        };
        acceptAttachment(attachment);
        continue;
      }
      if (file.name.match(/\.pdf$/i) || file.type === 'application/pdf') {
        if (!supportsFileAttachments) {
          setChatError('Selected model does not support file attachments. Switch model to attach PDFs.');
          continue;
        }
        if (file.size > MAX_PDF_ATTACHMENT_BYTES) {
          setChatError(`PDF attachments must be smaller than ${Math.round(MAX_PDF_ATTACHMENT_BYTES / 1_000_000)} MB.`);
          continue;
        }
        await attachPdfDocument(file, documentBatch, acceptAttachment);
        continue;
      }
      if (file.name.match(/\.(xlsx|xls|ods)$/i)) {
        if (!supportsFileAttachments) {
          setChatError('Selected model does not support file attachments. Switch model to attach spreadsheets.');
          continue;
        }
        const attachment: FileAttachment = {
          id: createAttachmentId(),
          name: file.name,
          type: file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          size: file.size,
          isSpreadsheetBinary: true,
          textContent: `[Binary spreadsheet ${file.name} (${Math.round(file.size / 1024)} KB). Export to CSV for full content access.]`,
        };
        acceptAttachment(attachment);
        continue;
      }
      if (!file.name.match(/\.(csv|json|txt|tsv|md|markdown)$/i)) continue;
      if (!supportsFileAttachments) {
        setChatError('Selected model does not support file attachments. Switch model to attach files.');
        continue;
      }
      if (file.size > MAX_TEXT_ATTACHMENT_BYTES) {
        setChatError(`Text attachments must be smaller than ${Math.round(MAX_TEXT_ATTACHMENT_BYTES / 1024)} KB.`);
        continue;
      }
      const text = await file.text();
      const attachment: FileAttachment = {
        id: createAttachmentId(),
        name: file.name,
        type: file.type || 'text/plain',
        size: file.size,
        textContent: text,
      };
      if (file.name.endsWith('.csv') || file.name.endsWith('.tsv')) {
        const { columns, rows } = parseCSV(text);
        attachment.csvColumns = columns;
        attachment.csvData = rows;
      }
      acceptAttachment(attachment);
    } catch (error) {
      if (!shouldContinueDocumentUploadBatch(error)) break;
      setChatError(`Could not read ${file.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export function useChatAttachments(activeModel: string) {
  const addAttachment = useViewerStore((s) => s.addChatAttachment);
  const setChatError = useViewerStore((s) => s.setChatError);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef(0);
  const documentUploadsRef = useRef<ReturnType<typeof createDocumentUploadGate> | null>(null);
  documentUploadsRef.current ??= createDocumentUploadGate();
  const documentUploads = documentUploadsRef.current;

  useEffect(() => () => documentUploads.cancel(), [activeModel, documentUploads]);

  const processFiles = useCallback(async (files: FileList | File[]) => {
    await processChatAttachmentFiles(files, {
      activeModel,
      documentUploads,
      addAttachment,
      setChatError,
    });
  }, [activeModel, addAttachment, setChatError, documentUploads]);

  const handleFileUpload = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    await processFiles(files);
    e.target.value = '';
  }, [processFiles]);

  const handleDragEnter = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current++;
    if (e.dataTransfer.types.includes('Files')) setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) setIsDragging(false);
  }, []);

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleDrop = useCallback(async (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragging(false);
    const files = e.dataTransfer.files;
    if (files.length > 0) await processFiles(files);
  }, [processFiles]);

  const handlePaste = useCallback(async (e: ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      await processFiles(imageFiles);
    }
  }, [processFiles]);

  const cancelUploads = useCallback(() => documentUploads.cancel(), [documentUploads]);

  return {
    fileInputRef,
    isDragging,
    cancelUploads,
    handleFileUpload,
    handleDragEnter,
    handleDragLeave,
    handleDragOver,
    handleDrop,
    handlePaste,
  };
}
