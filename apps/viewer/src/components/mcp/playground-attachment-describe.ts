/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Attachment prompt-hint formatter for `PlaygroundChat`: builds a concise
 * per-kind system prefix so the agent knows which MCP tool handles an
 * uploaded IDS/CSV/JSON/IFC/BCF/XML attachment.
 */

import { formatBytes as formatFileBytes } from './playground-files';
import type { UploadedFile } from './playground-uploads';

export function describePlaygroundAttachment(u: UploadedFile): string {
  const ext = u.name.toLowerCase().split('.').pop() ?? '';
  const head = `[Attached: ${u.name} · ${formatFileBytes(u.size)}]`;
  switch (ext) {
    case 'ids':
      return `${head} — IDS spec. Call ids_validate / ids_explain with ids_path: "${u.name}".`;
    case 'csv':
    case 'tsv': {
      const preview = u.text.split('\n').slice(0, 16).join('\n').slice(0, 2048);
      return `${head} — CSV data. First lines:\n\`\`\`\n${preview}\n\`\`\``;
    }
    case 'json': {
      const preview = u.text.slice(0, 2048);
      return `${head} — JSON. Preview:\n\`\`\`json\n${preview}${u.text.length > 2048 ? '\n…' : ''}\n\`\`\``;
    }
    case 'ifc':
      return `${head} — IFC file. The playground's loaded model is the primary one; treat this as background reference. Don't try to ingest it as a second model in v1.`;
    case 'bcf':
    case 'bcfzip':
      return `${head} — BCF bundle. The playground can only WRITE BCF in v1; tell the user this is read-only context.`;
    case 'xml':
      return `${head} — XML. If it looks like IDS, call ids_validate with ids_path: "${u.name}".`;
    default: {
      const preview = u.text.slice(0, 1024);
      return `${head}\n\`\`\`\n${preview}${u.text.length > 1024 ? '\n…' : ''}\n\`\`\``;
    }
  }
}
