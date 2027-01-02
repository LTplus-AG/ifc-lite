/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared constants, helper components, and utility functions for BCF panel components.
 */

import { useMemo } from 'react';
import { AlertCircle, CheckCircle, Clock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { useTranslation } from '@/i18n';
import { bcfTopicNumber } from '@/lib/bcf-topic-number';

// ============================================================================
// Constants
// ============================================================================

export const TOPIC_TYPES = ['Issue', 'Request', 'Comment', 'Error', 'Warning', 'Info'];
export const TOPIC_STATUSES = ['Open', 'In Progress', 'Resolved', 'Closed'];
export const PRIORITIES = ['High', 'Medium', 'Low'];

// ============================================================================
// Helper Components
// ============================================================================

export function StatusBadge({ status }: { status?: string }) {
  const { t } = useTranslation();
  const variant = useMemo(() => {
    switch (status?.toLowerCase()) {
      case 'open':
        return 'default';
      case 'in progress':
        return 'secondary';
      case 'resolved':
      case 'closed':
        return 'outline';
      default:
        return 'default';
    }
  }, [status]);

  const Icon = useMemo(() => {
    switch (status?.toLowerCase()) {
      case 'open':
        return AlertCircle;
      case 'in progress':
        return Clock;
      case 'resolved':
      case 'closed':
        return CheckCircle;
      default:
        return AlertCircle;
    }
  }, [status]);

  return (
    <Badge variant={variant} className="text-xs gap-1">
      <Icon className="h-3 w-3" />
      {status || t('bcf.helpers.statusOpen')}
    </Badge>
  );
}

/** The server's issue number, which tells topics with the same title apart (#15994). */
export function TopicNumber({ topic }: { topic: Parameters<typeof bcfTopicNumber>[0] }) {
  const number = bcfTopicNumber(topic);
  if (!number) return null;
  return (
    <span title={number} data-topic-number className="max-w-24 shrink-0 truncate text-xs font-medium tabular-nums leading-5 text-muted-foreground">
      {number}
    </span>
  );
}

/** Priority is a word on a muted chip; status is never hue (IFClite). */
export function PriorityBadge({ priority }: { priority?: string }) {
  if (!priority) return null;
  return (
    <Badge variant="outline" className="bg-muted text-xs text-foreground">
      {priority}
    </Badge>
  );
}

// ============================================================================
// Date Formatters
// ============================================================================

export function formatDate(isoDate: string | undefined): string {
  if (!isoDate) return '';
  const date = new Date(isoDate);
  if (isNaN(date.getTime())) return isoDate;
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatDateTime(isoDate: string | undefined): string {
  if (!isoDate) return '';
  const date = new Date(isoDate);
  if (isNaN(date.getTime())) return isoDate;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
