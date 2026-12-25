/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collaboration room panel — the live roster + room management surface.
 *
 * Registered as the `collab` workspace panel (see `@/lib/panels/registry`), so
 * it docks in the unified sidebar, floats, and pops out like every other
 * panel. Surfaces who is in the room, their role + activity, and room
 * management (copy invite link, revoke, kick, leave). All data comes from the
 * collab slice (`collabPeers`, `collabIdentity`, `collabRole`, `collabRoomId`,
 * `collabStatus`); presence updates stream in live.
 */

import { useCallback, useMemo, useState } from 'react';
import { Check, Link2, LocateFixed, LogOut, Share2, ShieldOff, UserMinus, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast';
import { useDialogs } from '@/components/ui/confirm-dialog';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import type { CollabRole } from '@/store/slices/collabSlice';
import { editsLostByLeaving } from '@/store/slices/unsent-edit-leave';
import { buildShareUrl, mintRoomToken } from '@/lib/collab/share-link';
import { describeSeedPhase, isCollabSeedInFlight } from '@/lib/collab/seed-phase';
import { peerViewpoint, type PeerCamera } from '@/lib/collab/peer-viewpoint';

interface RoomPanelProps {
  onClose: () => void;
}

/** Connection status → dot color + label key. */
const STATUS_META: Record<string, { tone: string; labelKey: TranslationKey; pulse: boolean }> = {
  connected: { tone: 'bg-ok-solid', labelKey: 'zonesPanel.roomPanel.status.live', pulse: true },
  syncing: { tone: 'bg-warn-solid', labelKey: 'zonesPanel.roomPanel.status.syncing', pulse: true },
  connecting: { tone: 'bg-warn-solid', labelKey: 'zonesPanel.roomPanel.status.connecting', pulse: true },
  indexeddb: { tone: 'bg-info-solid', labelKey: 'zonesPanel.roomPanel.status.local', pulse: false },
  memory: { tone: 'bg-info-solid', labelKey: 'zonesPanel.roomPanel.status.local', pulse: false },
  disconnected: { tone: 'bg-muted-foreground/50', labelKey: 'zonesPanel.roomPanel.status.offline', pulse: false },
};
/**
 * Overrides the connection status while the owner's initial seed is still
 * going in (#4446): the socket IS connected, but a room that does not yet
 * hold the model is not "Live" to anyone who would join it.
 */
const SEEDING_META = { tone: 'bg-warn-solid', labelKey: 'zonesPanel.roomPanel.status.uploading' as TranslationKey, pulse: true };

/** Role → badge label. The role is read from its label, so every badge uses
 *  the same neutral chip: a hue per role would read as a status (#8802 R5). */
const ROLE_LABEL: Record<CollabRole, TranslationKey> = {
  admin: 'zonesPanel.roomPanel.role.admin',
  editor: 'zonesPanel.roomPanel.role.editor',
  commenter: 'zonesPanel.roomPanel.role.commenter',
  viewer: 'zonesPanel.roomPanel.role.viewer',
};

function RoleBadge({ role }: { role: CollabRole }) {
  const { t } = useTranslation();
  return (
    <span className="shrink-0 rounded-full border border-border bg-muted px-1.5 py-px text-2xs font-medium leading-none text-muted-foreground">
      {t(ROLE_LABEL[role])}
    </span>
  );
}

/** A presence avatar — color dot with a soft ring + optional activity pulse. */
function PresenceDot({ color, active }: { color: string; active?: boolean }) {
  return (
    <span className="relative flex size-2.5 shrink-0 items-center justify-center">
      {active && (
        <span
          className="absolute inline-flex size-full animate-ping rounded-full opacity-60"
          style={{ backgroundColor: color }}
        />
      )}
      <span
        className="relative inline-flex size-2.5 rounded-full ring-2 ring-background"
        style={{ backgroundColor: color }}
      />
    </span>
  );
}

function PeerRow({
  color,
  name,
  isSelf,
  role,
  activity,
  selectionCount,
  index,
  onJump,
  onKick,
}: {
  color: string;
  name: string;
  isSelf?: boolean;
  role?: CollabRole;
  activity?: string;
  selectionCount?: number;
  index: number;
  onJump?: () => void;
  onKick?: () => void;
}) {
  const { t } = useTranslation();
  // Sub-line: activity (idle/measuring…) and/or selection count.
  const subParts: string[] = [];
  if (activity && activity !== 'active') subParts.push(activity);
  if (selectionCount && selectionCount > 0) subParts.push(t('zonesPanel.roomPanel.selectedCount', { count: selectionCount }));
  const subLine = subParts.join(' · ');
  return (
    <div
      className="group flex items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-muted/60"
      style={{ animationDelay: `${index * 30}ms` }}
    >
      <PresenceDot color={color} active={activity === 'active'} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-xs font-medium">{name}</span>
          {isSelf && <span className="text-2xs text-muted-foreground">{t('zonesPanel.roomPanel.youSuffix')}</span>}
        </div>
        {subLine && <span className="text-2xs capitalize text-muted-foreground">{subLine}</span>}
      </div>
      {role && <RoleBadge role={role} />}
      {onJump && (
        <IconButton
          label={t('zonesPanel.roomPanel.jumpToAriaLabel', { name })}
          tooltip={t('zonesPanel.roomPanel.jumpToTooltip')}
          tooltipSide="left"
          size="icon-sm"
          className="size-5 shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
          onClick={onJump}
        >
          <LocateFixed className="size-3" />
        </IconButton>
      )}
      {onKick && (
        <IconButton
          label={t('zonesPanel.roomPanel.removePeerAriaLabel', { name })}
          tooltip={t('zonesPanel.roomPanel.removeFromRoomTooltip')}
          tooltipSide="left"
          size="icon-sm"
          className="size-5 shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
          onClick={onKick}
        >
          <UserMinus className="size-3" />
        </IconButton>
      )}
    </div>
  );
}

export function RoomPanel({ onClose }: RoomPanelProps) {
  const { t } = useTranslation();
  const collabRoomId = useViewerStore((s) => s.collabRoomId);
  const collabStatus = useViewerStore((s) => s.collabStatus);
  const collabRole = useViewerStore((s) => s.collabRole);
  const collabIdentity = useViewerStore((s) => s.collabIdentity);
  const collabPeers = useViewerStore((s) => s.collabPeers);
  const seedPhase = useViewerStore((s) => s.collabSeedPhase);
  const seedProgress = useViewerStore((s) => s.collabSeedProgress);
  const stopCollab = useViewerStore((s) => s.stopCollab);
  const kickPeer = useViewerStore((s) => s.kickPeer);
  const revokeCollabLink = useViewerStore((s) => s.revokeCollabLink);

  const { confirmDialog } = useDialogs();

  const [copied, setCopied] = useState(false);
  const [revoked, setRevoked] = useState(false);

  const seeding = isCollabSeedInFlight(seedPhase);
  // A seed whose socket dropped is stalled, not progressing: the provider's
  // 'disconnected' wins over the upload badge so the user sees "Offline" and
  // knows to reconnect — while the copy link stays withheld and Leave still
  // says what it abandons, because the upload IS still pending.
  const stalled = seeding && collabStatus === 'disconnected';
  const uploading = seeding && !stalled;
  const status = uploading ? SEEDING_META : (STATUS_META[collabStatus] ?? STATUS_META.disconnected);
  const seedLabel = seeding ? describeSeedPhase(seedPhase, seedProgress) : null;
  const selfRole: CollabRole = collabRole ?? 'admin';
  const isAdmin = collabRole === 'admin';
  const peerCount = collabPeers.length + 1;

  const handleCopyLink = useCallback(async () => {
    if (!collabRoomId) return;
    try {
      // Share at the broadest non-owner level the inviter can grant.
      const role: CollabRole = isAdmin ? 'editor' : selfRole;
      const adminBearer = useViewerStore.getState().collabSelfToken ?? undefined;
      const token = await mintRoomToken({ roomId: collabRoomId, role, bearer: adminBearer });
      await navigator.clipboard.writeText(buildShareUrl(collabRoomId, token));
      useViewerStore.getState().setCollabLastShareToken(token);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch (err) {
      // Mint failures (expired admin bearer, room revoked) look exactly like a
      // blocked clipboard from the outside: log the cause, tell the user (#5600).
      console.warn('[collab] could not copy the room link', err);
      toast.error(t('zonesPanel.roomPanel.copyLinkFailed'));
    }
  }, [collabRoomId, isAdmin, selfRole, t]);

  const handleRevoke = useCallback(async () => {
    const ok = await revokeCollabLink();
    if (!ok) {
      toast.error(t('zonesPanel.roomPanel.revokeLinkFailed'));
      return;
    }
    setRevoked(true);
    setTimeout(() => setRevoked(false), 2000);
  }, [revokeCollabLink, t]);

  const handleKick = useCallback(async (clientId: number, name: string) => {
    if (!(await kickPeer(clientId))) toast.error(t('zonesPanel.roomPanel.removePeerFailed', { name }));
  }, [kickPeer, t]);

  const handleLeave = useCallback(async () => {
    const asked = useViewerStore.getState().collabSession;
    const lost = editsLostByLeaving(useViewerStore);
    if (lost > 0 && !(await confirmDialog({
      title: t('zonesPanel.roomPanel.leaveUnsentTitle'),
      description: t('zonesPanel.roomPanel.leaveUnsentDescription', { count: lost }),
      confirmLabel: t('zonesPanel.roomPanel.leaveUnsentConfirm'),
      destructive: true,
    }))) return;
    // The session may have ended, or another begun, also of the same room, while the question was open.
    const now = useViewerStore.getState();
    if (now.collabRoomId !== collabRoomId || now.collabSession !== asked) return;
    stopCollab();
    onClose();
  }, [confirmDialog, t, collabRoomId, stopCollab, onClose]);

  const jumpToPeer = useCallback(
    (camera: PeerCamera | undefined) => {
      if (!camera) return;
      const { cameraCallbacks, projectionMode } = useViewerStore.getState();
      cameraCallbacks.applyViewpoint?.(peerViewpoint(camera, projectionMode), true);
    },
    [],
  );

  const peerRows = useMemo(
    () =>
      collabPeers.filter((p) => p?.user).map((p, i) => {
        const clientId = (p as { clientId?: number }).clientId;
        const name = p.user.name ?? 'Guest';
        const camera = (p as { camera?: PeerCamera }).camera;
        const selection = (p as { selection?: string[] }).selection;
        return (
          <PeerRow
            key={p.user.id}
            color={p.user.color ?? 'var(--ifl-ink-3)'}
            name={name}
            role={(p as { role?: CollabRole }).role}
            activity={p.status ?? (p.tool && p.tool !== 'select' ? p.tool : undefined)}
            selectionCount={selection?.length}
            index={i + 1}
            onJump={camera ? () => jumpToPeer(camera) : undefined}
            onKick={isAdmin && clientId != null ? () => void handleKick(clientId, name) : undefined}
          />
        );
      }),
    [collabPeers, isAdmin, handleKick, jumpToPeer],
  );

  if (!collabRoomId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <Users className="size-6 text-muted-foreground" aria-hidden />
        <p className="text-sm font-medium">{t('zonesPanel.roomPanel.emptyTitle')}</p>
        <p className="max-w-52 text-xs text-muted-foreground">
          {t('zonesPanel.roomPanel.emptyDescription')}
        </p>
        <Button
          size="sm"
          className="mt-1 h-7 gap-1.5 px-3 text-2xs"
          onClick={() => window.dispatchEvent(new CustomEvent('ifc-lite:open-share-dialog'))}
        >
          <Share2 className="size-3.5" aria-hidden />
          {t('zonesPanel.roomPanel.createRoomButton')}
        </Button>
        <p className="max-w-48 text-2xs text-muted-foreground">
          {t('zonesPanel.roomPanel.inviteHint')}
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" aria-label={t('zonesPanel.roomPanel.rootAriaLabel')}>
      {/* Header */}
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <span className="relative flex size-2 items-center justify-center">
          {status.pulse && (
            <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-75 ${status.tone}`} />
          )}
          <span className={`relative inline-flex size-2 rounded-full ${status.tone}`} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold leading-tight">
            {uploading
              ? t('zonesPanel.roomPanel.uploadingModel')
              : t('zonesPanel.roomPanel.statusRoom', { status: t(status.labelKey) })}
          </div>
          {seedLabel && (
            <output className="block truncate text-2xs text-muted-foreground">
              {seedLabel}
            </output>
          )}
          <div className="truncate font-mono text-2xs text-muted-foreground">{collabRoomId}</div>
        </div>
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
          {peerCount}
        </span>
      </div>

      {/* Roster */}
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-px p-1.5">
          <PeerRow
            color={collabIdentity.color}
            name={collabIdentity.name}
            isSelf
            role={selfRole}
            index={0}
          />
          {peerRows}
          {peerRows.length === 0 && (
            <p className="px-1.5 py-2 text-2xs text-muted-foreground">
              {t('zonesPanel.roomPanel.onlyOneHereMessage')}
            </p>
          )}
        </div>
      </ScrollArea>

      {/* Actions */}
      <div className="flex flex-col gap-1.5 border-t p-2">
        <Button
          variant="secondary"
          size="sm"
          className="h-8 w-full justify-start gap-2"
          onClick={handleCopyLink}
          // Same rule as the Share dialog: no invite until the model is in the room.
          disabled={seeding}
          title={seeding ? t('zonesPanel.roomPanel.copyLinkUnavailableTitle') : undefined}
        >
          {copied ? <Check className="size-3.5" /> : <Link2 className="size-3.5" />}
          {copied ? t('zonesPanel.roomPanel.linkCopied') : t('zonesPanel.roomPanel.copyInviteLinkLabel')}
        </Button>
        <div className="flex items-center gap-1.5">
          {isAdmin && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 flex-1 justify-start gap-2 text-muted-foreground"
                  onClick={handleRevoke}
                >
                  <ShieldOff className="size-3.5" />
                  {revoked ? t('zonesPanel.roomPanel.revokedLabel') : t('zonesPanel.roomPanel.revokeLinkLabel')}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('zonesPanel.roomPanel.revokeLinkTooltip')}</TooltipContent>
            </Tooltip>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-8 flex-1 justify-start gap-2 text-destructive hover:text-destructive"
            onClick={() => void handleLeave()}
          >
            <LogOut className="size-3.5" />
            {seeding ? t('zonesPanel.roomPanel.leaveAbandonsUploadLabel') : t('zonesPanel.roomPanel.leaveRoomLabel')}
          </Button>
        </div>
      </div>
    </div>
  );
}
