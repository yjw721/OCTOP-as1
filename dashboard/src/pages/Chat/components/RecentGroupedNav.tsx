import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Dropdown, Modal, Input } from "antd";
import type { MenuProps } from "antd";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GitFork,
  Link2,
  ListChecks,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import cx from "classnames";
import type { Session } from "../hooks/useSessions";
import type { OctopAgent } from "../../../context/AgentContext";
import type { ChatProject } from "../../../api/modules/chatProject";
import { chatProjectApi } from "../../../api/modules/chatProject";
import { apiErrorMessage } from "../../../utils/apiError";
import { message as antMessage } from "../../../utils/antdMessage";
import { isImeComposing } from "../../../utils/ime";
import { confirmDeleteConversation } from "../utils/deleteConversation";
import { matchesNavQuery } from "../utils/navSessionSearch";
import {
  resolveSessionWorkStatus,
  type SessionWorkStatus,
} from "../utils/sessionWorkStatus";
import { ChatNavScopeEmpty } from "./ChatNavScopeTabs";
import SessionChannelIcon from "./SessionChannelIcon";
import SessionShareMark from "./SessionShareMark";
import SessionWorkStatusIcon from "./SessionWorkStatusIcon";
import { useExpertSort } from "../hooks/useExpertSort";
import type { ChatNavView } from "../utils/chatNavView";
import styles from "../index.module.less";

/** One conversation plus the expert it belongs to. */
export interface NavSessionEntry {
  session: Session;
  agent: OctopAgent;
}

/**
 * Stable identity of a conversation row. Thread ids are unique per user, but
 * the agent id is kept in the key so a stale row from another expert can never
 * be mistaken for the active one.
 */
export function sessionKey(agentId: string, threadId: string): string {
  return `${agentId}\u0000${threadId}`;
}

/**
 * Batch-selection state shared by the conversation rows and the group rows.
 *
 * Two independent sets are kept — one for conversations, one for groups — so
 * a user can select a mix of both and still act on each kind separately.
 */
export interface BatchSelection {
  /** Selected conversation keys (``agentId\u0000threadId``). */
  selectedSessions: ReadonlySet<string>;
  /** Selected group ids. */
  selectedGroups: ReadonlySet<string>;
  toggleSession: (key: string) => void;
  toggleGroup: (projectId: string) => void;
}

interface SessionActions {
  activeId: string | null;
  activeAgentId: string | null;
  searchQuery: string;
  liveWorkingIds: ReadonlySet<string>;
  onSelect: (sessionId: string, agentId: string) => void;
  onDelete: (
    agentId: string,
    id: string,
    compact: boolean,
  ) => void | Promise<boolean | null | void>;
  onRename: (agentId: string, id: string, name: string) => void;
  onPin: (agentId: string, id: string, pinned: boolean) => void;
  onFork: (agentId: string, id: string) => void;
  onShare?: (agentId: string, id: string) => void;
  onContribute: (agentId: string, id: string, contributed: boolean) => void;
  activeForkDisabled?: boolean;
  activeForkDisabledHint?: string;
  /** Conversation groups offered by the "move to group" submenu. */
  groups?: { id: string; name: string }[];
  /** Move a conversation into a group (``null`` = ungrouped). */
  onMoveToGroup?: (
    agentId: string,
    id: string,
    targetProjectId: string | null,
  ) => void | Promise<void>;
}

const SessionRow = memo(function SessionRow({
  entry,
  actions,
  selection,
}: {
  entry: NavSessionEntry;
  actions: SessionActions;
  /** Present while the batch manager is active. */
  selection?: BatchSelection;
}) {
  const { t } = useTranslation();
  const { session, agent } = entry;
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState(session.name);
  const menuInputRef = useCallback((node: HTMLInputElement | null) => {
    if (node) {
      node.focus();
      node.select();
    }
  }, []);

  const commitEdit = useCallback(() => {
    const trimmed = editValue.trim();
    if (trimmed && trimmed !== session.name) {
      actions.onRename(agent.agent_id, session.id, trimmed);
    }
    setIsEditing(false);
  }, [editValue, session.name, session.id, actions, agent.agent_id]);

  const owned = session.owned !== false;
  const groups = actions.groups ?? [];
  const forkDisabled = !session.hasActivity;
  const forkHint = forkDisabled ? t("chat.forkNoAssistant") : undefined;
  const workStatus: SessionWorkStatus = resolveSessionWorkStatus(
    session,
    actions.liveWorkingIds,
  );
  const isActive =
    session.id === actions.activeId && agent.agent_id === actions.activeAgentId;
  const rowKey = sessionKey(agent.agent_id, session.id);
  const selected = selection?.selectedSessions.has(rowKey) ?? false;

  const menuItems: MenuProps["items"] =
    owned && !selection
      ? [
          ...(actions.onShare
            ? [
                {
                  key: "share",
                  label: t("chat.publicShare.action", "分享链接"),
                  icon: <Link2 size={14} />,
                  onClick: ({
                    domEvent,
                  }: {
                    domEvent: { stopPropagation(): void };
                  }) => {
                    domEvent.stopPropagation();
                    actions.onShare?.(agent.agent_id, session.id);
                  },
                },
              ]
            : []),
          {
            key: "pin",
            label: session.pinned
              ? t("chat.unpin", "取消置顶")
              : t("chat.pin", "置顶"),
            icon: session.pinned ? <PinOff size={14} /> : <Pin size={14} />,
            onClick: ({
              domEvent,
            }: {
              domEvent: { stopPropagation(): void };
            }) => {
              domEvent.stopPropagation();
              actions.onPin(agent.agent_id, session.id, !session.pinned);
            },
          },
          {
            key: "fork",
            label: t("chat.fork", "分叉"),
            icon: <GitFork size={14} />,
            disabled: forkDisabled || (isActive && actions.activeForkDisabled),
            title:
              forkDisabled || (isActive && actions.activeForkDisabled)
                ? forkHint || actions.activeForkDisabledHint
                : undefined,
            onClick: ({
              domEvent,
            }: {
              domEvent: { stopPropagation(): void };
            }) => {
              domEvent.stopPropagation();
              actions.onFork(agent.agent_id, session.id);
            },
          },
          {
            key: "rename",
            label: t("common.rename"),
            icon: <Pencil size={14} />,
            onClick: ({
              domEvent,
            }: {
              domEvent: { stopPropagation(): void };
            }) => {
              domEvent.stopPropagation();
              setIsEditing(true);
            },
          },
          {
            key: "move",
            label: t("chat.sessionMoveToGroup", "移动到分组"),
            icon: <FolderInput size={14} />,
            children: [
              ...groups.map((group) => ({
                key: `move-to-${group.id}`,
                label: group.name,
                disabled: session.projectId === group.id,
                onClick: ({
                  domEvent,
                }: {
                  domEvent: { stopPropagation(): void };
                }) => {
                  domEvent.stopPropagation();
                  void actions.onMoveToGroup?.(
                    agent.agent_id,
                    session.id,
                    group.id,
                  );
                },
              })),
              ...(groups.length > 0 ? [{ type: "divider" as const }] : []),
              {
                key: "move-to-ungrouped",
                label: t("chat.projectUngrouped", "未分组"),
                disabled: !session.projectId,
                onClick: ({
                  domEvent,
                }: {
                  domEvent: { stopPropagation(): void };
                }) => {
                  domEvent.stopPropagation();
                  void actions.onMoveToGroup?.(agent.agent_id, session.id, null);
                },
              },
            ],
          },
          {
            key: "delete",
            label: t("common.delete", "Delete"),
            icon: <Trash2 size={14} />,
            danger: true,
            onClick: ({
              domEvent,
            }: {
              domEvent: { stopPropagation(): void };
            }) => {
              domEvent.stopPropagation();
              confirmDeleteConversation(t, (compact) =>
                actions.onDelete(agent.agent_id, session.id, compact),
              );
            },
          },
        ]
      : [];

  return (
    <div
      className={cx(
        styles.sessionRow,
        isActive && styles.sessionRowActive,
        session.pinned && styles.sessionRowPinned,
        selection && selected && styles.sessionRowSelected,
      )}
      onClick={() => {
        if (selection) {
          selection.toggleSession(rowKey);
          return;
        }
        if (!isEditing) actions.onSelect(session.id, agent.agent_id);
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !isEditing) {
          if (selection) {
            selection.toggleSession(rowKey);
            return;
          }
          actions.onSelect(session.id, agent.agent_id);
        }
      }}
    >
      {selection ? (
        <span className={styles.batchCheckboxSlot}>
          <input
            type="checkbox"
            className={styles.batchCheckbox}
            checked={selected}
            aria-label={t("chat.batchSelectConversation", "选择对话")}
            onClick={(e) => e.stopPropagation()}
            onChange={() => selection.toggleSession(rowKey)}
          />
        </span>
      ) : (
        <span className={styles.sessionRowLead}>
          {workStatus !== "idle" ? (
            <SessionWorkStatusIcon status={workStatus} />
          ) : (
            <SessionChannelIcon
              channelType={session.channelType}
              size={12}
              className={styles.sessionRowIcon}
            />
          )}
        </span>
      )}
      {isEditing ? (
        <input
          ref={menuInputRef}
          className={styles.sessionNameInput}
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onBlur={commitEdit}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === "Enter") commitEdit();
            if (e.key === "Escape") {
              setEditValue(session.name);
              setIsEditing(false);
            }
          }}
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <>
          <span className={styles.sessionRowTitleGroup}>
            {session.lastTurn &&
              !session.turnActive &&
              ["failed", "limit_reached"].includes(session.lastTurn.status) && (
                <span className={styles.turnResult}>
                  {t("chat.turn." + session.lastTurn.status)}
                </span>
              )}
            <span className={styles.sessionRowTitle}>{session.name}</span>
            <SessionShareMark
              contributed={session.contributed}
              owned={session.owned}
            />
          </span>
          <span className={styles.navSessionAgent} title={agent.name}>
            {agent.name}
          </span>
          {session.pinned ? (
            <span className={styles.sessionRowPinIndicator} title={t("chat.unpin")}>
              <Pin size={12} strokeWidth={2} />
            </span>
          ) : null}
          {menuItems.length > 0 ? (
            <Dropdown
              menu={{ items: menuItems }}
              trigger={["click"]}
              placement="bottomRight"
            >
              <button
                type="button"
                className={styles.sessionRowMore}
                aria-label={t("common.more", "More")}
                onClick={(e) => e.stopPropagation()}
              >
                <MoreHorizontal size={15} />
              </button>
            </Dropdown>
          ) : null}
        </>
      )}
    </div>
  );
});

type RecentBucketId = "today" | "yesterday" | "last7" | "earlier";

/**
 * Toolbar shown while the batch manager is active.
 *
 * Two independent selection sets live side by side (conversations and
 * groups), so the toolbar switches between them with a segmented control and
 * only offers the actions that apply to the active target.
 */
function BatchToolbar({
  target,
  onTargetChange,
  sessionCount,
  groupCount,
  busy,
  onSelectAllSessions,
  onSelectAllGroups,
  onPin,
  onUnpin,
  onMove,
  onDelete,
  onRenameGroups,
  onMoveGroupContents,
  onDeleteGroups,
  onExit,
  groups,
}: {
  target: "sessions" | "groups";
  onTargetChange: (target: "sessions" | "groups") => void;
  sessionCount: number;
  groupCount: number;
  busy: boolean;
  onSelectAllSessions: () => void;
  onSelectAllGroups: () => void;
  onPin: () => void;
  onUnpin: () => void;
  onMove: (targetProjectId: string | null) => void | Promise<void>;
  onDelete: () => void;
  onRenameGroups: () => void;
  onMoveGroupContents: (targetProjectId: string | null) => void | Promise<void>;
  onDeleteGroups: () => void;
  onExit: () => void;
  groups: { id: string; name: string }[];
}) {
  const { t } = useTranslation();
  const [moveOpen, setMoveOpen] = useState(false);
  const [groupMoveOpen, setGroupMoveOpen] = useState(false);

  const moveItems: MenuProps["items"] = [
    ...groups.map((group) => ({
      key: `bulk-move-${group.id}`,
      label: group.name,
      onClick: () => {
        setMoveOpen(false);
        void onMove(group.id);
      },
    })),
    ...(groups.length > 0 ? [{ type: "divider" as const }] : []),
    {
      key: "bulk-move-ungrouped",
      label: t("chat.projectUngrouped", "未分组"),
      onClick: () => {
        setMoveOpen(false);
        void onMove(null);
      },
    },
  ];

  const groupMoveItems: MenuProps["items"] = [
    ...groups.map((group) => ({
      key: `bulk-group-move-${group.id}`,
      label: group.name,
      onClick: () => {
        setGroupMoveOpen(false);
        void onMoveGroupContents(group.id);
      },
    })),
    ...(groups.length > 0 ? [{ type: "divider" as const }] : []),
    {
      key: "bulk-group-move-ungrouped",
      label: t("chat.projectUngrouped", "未分组"),
      onClick: () => {
        setGroupMoveOpen(false);
        void onMoveGroupContents(null);
      },
    },
  ];

  return (
    <div className={styles.batchToolbar}>
      <div className={styles.batchToolbarTop}>
        <div className={styles.batchTargetSwitch}>
          <button
            type="button"
            className={cx(
              styles.batchTargetButton,
              target === "sessions" && styles.batchTargetButtonActive,
            )}
            onClick={() => onTargetChange("sessions")}
          >
            {t("chat.batchTargetConversations", "对话")} ·{" "}
            {t("chat.batchSelectedCount", {
              count: sessionCount,
              defaultValue: "已选 {{count}}",
            })}
          </button>
          <button
            type="button"
            className={cx(
              styles.batchTargetButton,
              target === "groups" && styles.batchTargetButtonActive,
            )}
            onClick={() => onTargetChange("groups")}
          >
            {t("chat.batchTargetGroups", "分组")} ·{" "}
            {t("chat.batchSelectedCount", {
              count: groupCount,
              defaultValue: "已选 {{count}}",
            })}
          </button>
        </div>
        <button
          type="button"
          className={styles.batchExitButton}
          aria-label={t("chat.batchExit", "退出批量管理")}
          onClick={onExit}
        >
          <X size={14} aria-hidden />
        </button>
      </div>

      {target === "sessions" ? (
        <div className={styles.batchToolbarActions}>
          <button
            type="button"
            className={styles.batchActionButton}
            onClick={onSelectAllSessions}
          >
            {t("chat.batchSelectAll", "全选")}
          </button>
          <button
            type="button"
            className={styles.batchActionButton}
            disabled={busy || sessionCount === 0}
            onClick={onPin}
          >
            <Pin size={13} aria-hidden />
            <span>{t("chat.batchPin", "置顶")}</span>
          </button>
          <button
            type="button"
            className={styles.batchActionButton}
            disabled={busy || sessionCount === 0}
            onClick={onUnpin}
          >
            <PinOff size={13} aria-hidden />
            <span>{t("chat.batchUnpin", "取消置顶")}</span>
          </button>
          <Dropdown
            menu={{ items: moveItems }}
            trigger={["click"]}
            open={moveOpen}
            onOpenChange={setMoveOpen}
            placement="bottomLeft"
          >
            <button
              type="button"
              className={styles.batchActionButton}
              disabled={busy || sessionCount === 0}
            >
              <FolderInput size={13} aria-hidden />
              <span>{t("chat.batchMove", "移动到")}</span>
            </button>
          </Dropdown>
          <button
            type="button"
            className={cx(styles.batchActionButton, styles.batchActionDanger)}
            disabled={busy || sessionCount === 0}
            onClick={onDelete}
          >
            <Trash2 size={13} aria-hidden />
            <span>{t("chat.batchDelete", "删除")}</span>
          </button>
        </div>
      ) : (
        <div className={styles.batchToolbarActions}>
          <button
            type="button"
            className={styles.batchActionButton}
            onClick={onSelectAllGroups}
          >
            {t("chat.batchSelectAll", "全选")}
          </button>
          <button
            type="button"
            className={styles.batchActionButton}
            disabled={busy || groupCount === 0}
            onClick={onRenameGroups}
          >
            <Pencil size={13} aria-hidden />
            <span>{t("chat.batchRename", "重命名")}</span>
          </button>
          <Dropdown
            menu={{ items: groupMoveItems }}
            trigger={["click"]}
            open={groupMoveOpen}
            onOpenChange={setGroupMoveOpen}
            placement="bottomLeft"
          >
            <button
              type="button"
              className={styles.batchActionButton}
              disabled={busy || groupCount === 0}
            >
              <FolderInput size={13} aria-hidden />
              <span>{t("chat.batchMoveContents", "移动组内对话")}</span>
            </button>
          </Dropdown>
          <button
            type="button"
            className={cx(styles.batchActionButton, styles.batchActionDanger)}
            disabled={busy || groupCount === 0}
            onClick={onDeleteGroups}
          >
            <Trash2 size={13} aria-hidden />
            <span>{t("chat.batchDelete", "删除")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

function timeBucket(iso: string | null): RecentBucketId {
  if (!iso) return "earlier";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "earlier";
  const now = new Date();
  const startToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  if (ts >= startToday) return "today";
  if (ts >= startToday - 86400000) return "yesterday";
  if (ts >= startToday - 7 * 86400000) return "last7";
  return "earlier";
}

function sortEntries(a: NavSessionEntry, b: NavSessionEntry): number {
  if (a.session.pinned !== b.session.pinned) return a.session.pinned ? -1 : 1;
  const ta = a.session.updatedAt ? Date.parse(a.session.updatedAt) : 0;
  const tb = b.session.updatedAt ? Date.parse(b.session.updatedAt) : 0;
  if (ta !== tb) return tb - ta;
  return b.session.id.localeCompare(a.session.id);
}

interface RecentGroupedNavProps extends SessionActions {
  view: ChatNavView;
  entries: NavSessionEntry[];
  projects: ChatProject[];
  onProjectsChanged?: () => void;
  onRefreshSessions?: () => void | Promise<unknown>;
  /** Empty-state guidance when no expert can chat yet. */
  hasChattableAgents?: boolean;
  unreadyExperts?: number;
  onCreateExpert?: () => void;
  /** Create a new conversation group (the "+" next to the view tabs). */
  onCreateGroup?: () => void;
}

const BUCKET_ORDER: readonly RecentBucketId[] = [
  "today",
  "yesterday",
  "last7",
  "earlier",
];

const BUCKET_LABELS: Record<
  RecentBucketId,
  { key: string; fallback: string }
> = {
  today: { key: "chat.navToday", fallback: "今天" },
  yesterday: { key: "chat.navYesterday", fallback: "昨天" },
  last7: { key: "chat.navLast7Days", fallback: "最近 7 天" },
  earlier: { key: "chat.navEarlier", fallback: "更早" },
};

export default function RecentGroupedNav({
  view,
  entries,
  projects,
  onProjectsChanged,
  onRefreshSessions,
  hasChattableAgents = true,
  unreadyExperts = 0,
  onCreateExpert,
  ...actions
}: RecentGroupedNavProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { mode: sortMode } = useExpertSort();
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [editor, setEditor] = useState<
    | { mode: "create" | "rename"; project?: ChatProject }
    | { mode: "bulkRename"; projects: ChatProject[] }
    | null
  >(null);
  const [draftName, setDraftName] = useState("");
  const [saving, setSaving] = useState(false);

  // ── Batch management ────────────────────────────────────────────────
  const [batchMode, setBatchMode] = useState(false);
  const [selectedSessions, setSelectedSessions] = useState<Set<string>>(
    new Set(),
  );
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  // Which kind of object the batch toolbar acts on. A user may select both
  // kinds at once, so the toolbar needs to know what the buttons target.
  const [batchTarget, setBatchTarget] = useState<"sessions" | "groups">(
    "sessions",
  );

  const toggleSelectedSession = useCallback((key: string) => {
    setSelectedSessions((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleSelectedGroup = useCallback((projectId: string) => {
    setSelectedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  }, []);

  const exitBatchMode = useCallback(() => {
    setBatchMode(false);
    setSelectedSessions(new Set());
    setSelectedGroups(new Set());
  }, []);

  /**
   * Clear a selection after a batch action without leaving batch mode.
   *
   * Batch actions deliberately keep the toolbar alive: a user who pinned ten
   * conversations usually wants to move or delete the next ten straight
   * away, and forcing them back through "batch manage" each time is needlessly
   * slow. Only the selection of the acted-upon kind is reset, so the other
   * kind stays untouched.
   */
  const clearSessionSelection = useCallback(() => {
    setSelectedSessions(new Set());
  }, []);

  const clearGroupSelection = useCallback(() => {
    setSelectedGroups(new Set());
  }, []);

  const toggleGroup = useCallback((id: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const filtered = useMemo(() => {
    const q = actions.searchQuery.trim().toLowerCase();
    const list = q
      ? entries.filter(
          (e) =>
            matchesNavQuery(e.session.name, q) ||
            matchesNavQuery(e.agent.name, q),
        )
      : entries;
    // Newest / oldest sorting also applies to conversations inside each view.
    if (sortMode === "recent") return [...list].sort(sortEntries);
    return [...list].sort((a, b) => {
      const ta = a.session.updatedAt ? Date.parse(a.session.updatedAt) : 0;
      const tb = b.session.updatedAt ? Date.parse(b.session.updatedAt) : 0;
      return sortMode === "oldest" ? ta - tb : tb - ta;
    });
  }, [entries, actions.searchQuery, sortMode]);

  const recentBuckets = useMemo(() => {
    const map = new Map<RecentBucketId, NavSessionEntry[]>();
    for (const entry of filtered) {
      const id = timeBucket(entry.session.updatedAt);
      const list = map.get(id) ?? [];
      list.push(entry);
      map.set(id, list);
    }
    return BUCKET_ORDER.map((id) => ({
      id,
      label: t(BUCKET_LABELS[id].key, BUCKET_LABELS[id].fallback),
      entries: map.get(id) ?? [],
    })).filter((bucket) => bucket.entries.length > 0);
  }, [filtered, t]);

  const groupedBuckets = useMemo(() => {
    const byProject = new Map<string, NavSessionEntry[]>();
    const ungrouped: NavSessionEntry[] = [];
    for (const entry of filtered) {
      const pid = entry.session.projectId;
      if (pid) {
        const list = byProject.get(pid) ?? [];
        list.push(entry);
        byProject.set(pid, list);
      } else {
        ungrouped.push(entry);
      }
    }
    type Section = {
      id: string;
      label: string;
      icon: "folder" | "plain";
      entries: NavSessionEntry[];
      /** Present for real groups; absent for the ungrouped bucket. */
      project?: ChatProject;
    };
    const sections: Section[] = projects.map((project) => ({
      id: project.project_id,
      label: project.name,
      icon: "folder",
      entries: byProject.get(project.project_id) ?? [],
      project,
    }));
    sections.push({
      id: "__ungrouped__",
      label: t("chat.projectUngrouped", "未分组"),
      icon: "plain" as const,
      entries: ungrouped,
    });
    // Keep orphaned project ids (deleted group with threads still tagged).
    for (const [pid, list] of byProject) {
      if (!sections.some((s) => s.id === pid)) {
        sections.unshift({
          id: pid,
          label: t("chat.projectMissing", "已删除的分组"),
          icon: "folder" as const,
          entries: list,
        });
      }
    }
    // Empty groups must stay visible: a group the user just created has no
    // conversations yet, and hiding it makes "new group" look like it failed.
    // The ungrouped bucket is always shown as the catch-all section.
    return sections.filter(
      (s) => s.entries.length > 0 || s.id === "__ungrouped__" || s.project,
    );
  }, [filtered, projects, t]);

  // A group the user just created is empty by definition, so the grouped view
  // must still list its header row. Otherwise the freshly created group never
  // shows up and the action looks broken. The "no conversations" hint is kept
  // alongside the group rows instead of replacing them.
  const hasRealGroups = groupedBuckets.some((s) => s.project);
  const showEmptyHint = filtered.length === 0 && !batchMode;
  const showGroupRows =
    filtered.length > 0 ||
    batchMode ||
    (hasRealGroups && actions.searchQuery.trim().length === 0);

  const saveEditor = useCallback(async () => {
    const name = draftName.trim();
    if (!name) {
      antMessage.warning(t("chat.projectNameRequired", "请输入分组名称"));
      return;
    }
    setSaving(true);
    try {
      if (editor?.mode === "rename" && editor.project) {
        await chatProjectApi.update(editor.project.project_id, { name });
        antMessage.success(t("chat.projectRenamed", "分组已重命名"));
      } else if (editor?.mode === "bulkRename") {
        // Rename every selected group with one shared name. Group names are
        // unique per user, so a collision is reported and the rest still run.
        let renamed = 0;
        for (const project of editor.projects) {
          if (project.name === name) continue;
          try {
            await chatProjectApi.update(project.project_id, { name });
            renamed += 1;
          } catch (error) {
            antMessage.error(
              apiErrorMessage(
                error,
                t("chat.batchGroupRenameFailed", "重命名分组失败"),
                t,
              ),
            );
          }
        }
        antMessage.success(
          t("chat.batchGroupRenamed", {
            count: renamed,
            defaultValue: "已重命名 {{count}} 个分组",
          }),
        );
        clearGroupSelection();
      } else {
        await chatProjectApi.create({ name });
        antMessage.success(t("chat.projectCreated", "分组已创建"));
      }
      setEditor(null);
      setDraftName("");
      onProjectsChanged?.();
      void onRefreshSessions?.();
    } catch (error) {
      antMessage.error(
        apiErrorMessage(error, t("chat.projectSaveFailed", "保存分组失败"), t),
      );
    } finally {
      setSaving(false);
    }
  }, [
    clearGroupSelection,
    draftName,
    editor,
    onProjectsChanged,
    onRefreshSessions,
    t,
  ]);

  const projectMenu = useMemo<MenuProps["items"]>(() => {
    const items: MenuProps["items"] = [
      {
        key: "create",
        label: (
          <span>
            <Plus size={13} style={{ marginRight: 6 }} />
            {t("chat.projectCreate", "新建分组")}
          </span>
        ),
        onClick: () => {
          setEditor({ mode: "create" });
          setDraftName("");
        },
      },
    ];
    if (projects.length > 0) {
      items.push({ type: "divider" });
      for (const project of projects) {
        items.push({
          key: `rename-${project.project_id}`,
          label: `${t("chat.projectRename", "重命名")}: ${project.name}`,
          onClick: () => {
            setEditor({ mode: "rename", project });
            setDraftName(project.name);
          },
        });
      }
    }
    return items;
  }, [projects, t]);

  /** Move a conversation between groups (or back to the ungrouped bucket). */
  const moveToGroup = useCallback(
    async (
      _agentId: string,
      sessionId: string,
      targetProjectId: string | null,
    ) => {
      const current =
        entries.find((entry) => entry.session.id === sessionId)?.session
          .projectId ?? null;
      if (current === targetProjectId) return;
      try {
        if (current) {
          await chatProjectApi.unassignThread(current, sessionId);
        }
        if (targetProjectId) {
          await chatProjectApi.assignThread(targetProjectId, sessionId);
        }
        antMessage.success(t("chat.sessionMoved", "会话已移动"));
        onProjectsChanged?.();
        void onRefreshSessions?.();
      } catch (error) {
        antMessage.error(
          apiErrorMessage(error, t("chat.sessionMoveFailed", "移动会话失败"), t),
        );
      }
    },
    [entries, onProjectsChanged, onRefreshSessions, t],
  );

  /** Delete a group; its conversations fall back to the ungrouped bucket. */
  const deleteGroup = useCallback(
    (project: ChatProject) => {
      Modal.confirm({
        title: t("chat.projectDeleteTitle", "删除项目分组？"),
        content: t(
          "chat.projectDeleteHint",
          "组内对话将被移到「未分组」，不会被删除。",
        ),
        okText: t("common.confirm", "确认"),
        okButtonProps: { danger: true },
        cancelText: t("common.cancel", "取消"),
        onOk: async () => {
          try {
            const result = await chatProjectApi.remove(project.project_id);
            antMessage.success(
              t(
                "chat.projectDeleted",
                "分组已删除，{{count}} 条对话已移到未分组",
                { count: result?.unlinked_threads ?? 0 },
              ),
            );
            onProjectsChanged?.();
            void onRefreshSessions?.();
          } catch (error) {
            antMessage.error(
              apiErrorMessage(
                error,
                t("chat.projectDeleteFailed", "删除分组失败"),
                t,
              ),
            );
            throw error;
          }
        },
      });
    },
    [onProjectsChanged, onRefreshSessions, t],
  );

  /** Per-group overflow menu: rename and delete. */
  const groupMenu = useCallback(
    (project: ChatProject): MenuProps["items"] => [
      {
        key: "rename",
        label: t("chat.projectRename", "重命名"),
        icon: <Pencil size={14} />,
        onClick: ({ domEvent }: { domEvent: { stopPropagation(): void } }) => {
          domEvent.stopPropagation();
          setEditor({ mode: "rename", project });
          setDraftName(project.name);
        },
      },
      {
        key: "delete",
        label: t("chat.projectDelete", "删除"),
        icon: <Trash2 size={14} />,
        danger: true,
        onClick: ({ domEvent }: { domEvent: { stopPropagation(): void } }) => {
          domEvent.stopPropagation();
          deleteGroup(project);
        },
      },
    ],
    [deleteGroup, t],
  );

  // ── Batch operations ─────────────────────────────────────────────────
  // Everything below reuses the single-item API; the batch is a client-side
  // loop so no backend endpoint has to change.

  /** Conversation rows currently rendered (respects the active filter). */
  const visibleSessionKeys = useMemo(
    () =>
      filtered.map((entry) => sessionKey(entry.agent.agent_id, entry.session.id)),
    [filtered],
  );

  /** Group rows currently rendered. */
  const visibleGroupIds = useMemo(
    () => groupedBuckets.map((section) => section.id).filter((id) => id !== "__ungrouped__"),
    [groupedBuckets],
  );

  const selectedSessionItems = useMemo(() => {
    const items: { agentId: string; id: string }[] = [];
    for (const entry of entries) {
      const key = sessionKey(entry.agent.agent_id, entry.session.id);
      if (selectedSessions.has(key)) {
        items.push({ agentId: entry.agent.agent_id, id: entry.session.id });
      }
    }
    return items;
  }, [entries, selectedSessions]);

  const selectedProjectList = useMemo(
    () => projects.filter((project) => selectedGroups.has(project.project_id)),
    [projects, selectedGroups],
  );

  const allVisibleSelected =
    visibleSessionKeys.length > 0 &&
    visibleSessionKeys.every((key) => selectedSessions.has(key));

  const toggleSelectAll = useCallback(() => {
    setSelectedSessions((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const key of visibleSessionKeys) next.delete(key);
      } else {
        for (const key of visibleSessionKeys) next.add(key);
      }
      return next;
    });
  }, [allVisibleSelected, visibleSessionKeys]);

  const toggleSelectAllGroups = useCallback(() => {
    setSelectedGroups((prev) => {
      const next = new Set(prev);
      const all = visibleGroupIds.every((id) => next.has(id));
      for (const id of visibleGroupIds) {
        if (all) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }, [visibleGroupIds]);

  /** Pin or unpin every selected conversation. */
  const bulkPin = useCallback(
    async (pinned: boolean) => {
      if (selectedSessionItems.length === 0) return;
      setBatchBusy(true);
      try {
        for (const item of selectedSessionItems) {
          actions.onPin(item.agentId, item.id, pinned);
        }
        antMessage.success(
          t("chat.batchPinned", {
            count: selectedSessionItems.length,
            defaultValue: "已置顶 {{count}} 条对话",
          }),
        );
        clearSessionSelection();
      } finally {
        setBatchBusy(false);
      }
    },
    [actions, clearSessionSelection, selectedSessionItems, t],
  );

  /** Move every selected conversation into one group (or out of any group). */
  const bulkMove = useCallback(
    async (targetProjectId: string | null) => {
      if (selectedSessionItems.length === 0) return;
      setBatchBusy(true);
      try {
        for (const item of selectedSessionItems) {
          await moveToGroup(item.agentId, item.id, targetProjectId);
        }
        antMessage.success(
          t("chat.batchMoved", {
            count: selectedSessionItems.length,
            defaultValue: "已移动 {{count}} 条对话",
          }),
        );
        clearSessionSelection();
      } catch (error) {
        antMessage.error(
          apiErrorMessage(error, t("chat.batchMoveFailed", "批量移动失败"), t),
        );
      } finally {
        setBatchBusy(false);
      }
    },
    [clearSessionSelection, moveToGroup, selectedSessionItems, t],
  );

  /** Delete every selected conversation. */
  const bulkDelete = useCallback(async () => {
    if (selectedSessionItems.length === 0) return;
    Modal.confirm({
      title: t("chat.batchDeleteTitle", "批量删除对话？"),
      content: t("chat.batchDeleteHint", {
        count: selectedSessionItems.length,
        defaultValue: "将删除 {{count}} 条对话，此操作不可撤销。",
      }),
      okText: t("common.confirm", "确认"),
      okButtonProps: { danger: true },
      cancelText: t("common.cancel", "取消"),
      onOk: async () => {
        setBatchBusy(true);
        try {
          for (const item of selectedSessionItems) {
            await actions.onDelete?.(item.agentId, item.id, false);
          }
          antMessage.success(
            t("chat.batchDeleted", {
              count: selectedSessionItems.length,
              defaultValue: "已删除 {{count}} 条对话",
            }),
          );
          clearSessionSelection();
        } catch (error) {
          antMessage.error(
            apiErrorMessage(error, t("chat.batchDeleteFailed", "批量删除失败"), t),
          );
          throw error;
        } finally {
          setBatchBusy(false);
        }
      },
    });
  }, [actions, clearSessionSelection, selectedSessionItems, t]);

  /** Rename every selected group with one shared name. */
  const bulkRenameGroups = useCallback(() => {
    if (selectedProjectList.length === 0) return;
    setEditor({ mode: "bulkRename", projects: selectedProjectList });
    setDraftName(selectedProjectList[0].name);
  }, [selectedProjectList]);

  /** Move every conversation of the selected groups into one target group. */
  const bulkMoveGroupContents = useCallback(
    async (targetProjectId: string | null) => {
      const moving = selectedProjectList
        .filter((project) => project.project_id !== targetProjectId)
        .flatMap((project) =>
          filtered
            .filter((entry) => entry.session.projectId === project.project_id)
            .map((entry) => ({
              agentId: entry.agent.agent_id,
              id: entry.session.id,
            })),
        );
      if (moving.length === 0) {
        antMessage.warning(
          t("chat.batchGroupEmpty", "所选分组内没有对话"),
        );
        return;
      }
      setBatchBusy(true);
      try {
        for (const item of moving) {
          await moveToGroup(item.agentId, item.id, targetProjectId);
        }
        antMessage.success(
          t("chat.batchGroupMoved", {
            count: moving.length,
            defaultValue: "已移动 {{count}} 条对话",
          }),
        );
        clearGroupSelection();
      } catch (error) {
        antMessage.error(
          apiErrorMessage(error, t("chat.batchMoveFailed", "批量移动失败"), t),
        );
      } finally {
        setBatchBusy(false);
      }
    },
    [clearGroupSelection, filtered, moveToGroup, selectedProjectList, t],
  );

  /** Delete every selected group. */
  const bulkDeleteGroups = useCallback(() => {
    if (selectedProjectList.length === 0) return;
    Modal.confirm({
      title: t("chat.batchGroupDeleteTitle", "批量删除分组？"),
      content: t("chat.batchGroupDeleteHint", {
        count: selectedProjectList.length,
        defaultValue:
          "将删除 {{count}} 个分组，组内对话会被移到「未分组」，不会被删除。",
      }),
      okText: t("common.confirm", "确认"),
      okButtonProps: { danger: true },
      cancelText: t("common.cancel", "取消"),
      onOk: async () => {
        setBatchBusy(true);
        try {
          for (const project of selectedProjectList) {
            await chatProjectApi.remove(project.project_id);
          }
          antMessage.success(
            t("chat.batchGroupDeleted", {
              count: selectedProjectList.length,
              defaultValue: "已删除 {{count}} 个分组",
            }),
          );
          onProjectsChanged?.();
          void onRefreshSessions?.();
          clearGroupSelection();
        } catch (error) {
          antMessage.error(
            apiErrorMessage(
              error,
              t("chat.batchGroupDeleteFailed", "批量删除分组失败"),
              t,
            ),
          );
          throw error;
        } finally {
          setBatchBusy(false);
        }
      },
    });
  }, [
    clearGroupSelection,
    onProjectsChanged,
    onRefreshSessions,
    selectedProjectList,
    t,
  ]);

  const selection: BatchSelection | undefined = batchMode
    ? {
        selectedSessions,
        selectedGroups,
        toggleSession: toggleSelectedSession,
        toggleGroup: toggleSelectedGroup,
      }
    : undefined;
  // Keep the nav calm: the batch action bar only appears once something is
  // actually selected. Entering batch mode merely reveals quiet checkboxes.
  const hasSelection = selectedSessions.size > 0 || selectedGroups.size > 0;

  // Group-aware row actions: the "move to group" submenu is fed from the
  // groups this user owns, and moving goes through the project API.
  const sessionActions: SessionActions = {
    ...actions,
    groups: projects.map((project) => ({
      id: project.project_id,
      name: project.name,
    })),
    onMoveToGroup: moveToGroup,
  };

  const empty = useMemo(() => {
    if (actions.searchQuery.trim()) {
      return (
        <div className={styles.agentCardSessionsEmpty}>
          {t("chat.noSearchResults", "没有匹配的会话")}
        </div>
      );
    }
    // Preserve the expert setup guidance from the old per-expert rail: a user
    // with zero experts and one with an unconfigured expert need different
    // next steps, even when the new recent/grouped view has no conversations.
    if (unreadyExperts > 0) {
      return (
        <div className={styles.sessionEmptyAgents}>
          <p className={styles.sessionEmptyAgentsTitle}>
            {t("chat.noAgentsTitle")}
          </p>
          <p className={styles.sessionEmptyAgentsText}>
            {t("chat.noChattableAgentsHint")}
          </p>
          <button
            type="button"
            className={styles.sessionEmptyAgentsLink}
            onClick={() => navigate("/experts")}
          >
            {t("chat.goToExperts")}
          </button>
        </div>
      );
    }
    if (!hasChattableAgents) {
      return (
        <ChatNavScopeEmpty
          scope="experts"
          onCreate={() => onCreateExpert?.()}
        />
      );
    }
    return (
      <div className={styles.agentCardSessionsEmpty}>
        {t("chat.navEmptyConversations", "还没有对话，选择一个专家开始聊天。")}
      </div>
    );
  }, [
    actions.searchQuery,
    hasChattableAgents,
    onCreateExpert,
    navigate,
    t,
    unreadyExperts,
  ]);

  return (
    <div className={styles.recentGroupedNav}>
      {batchMode && hasSelection ? (
        <BatchToolbar
          target={batchTarget}
          onTargetChange={setBatchTarget}
          sessionCount={selectedSessions.size}
          groupCount={selectedGroups.size}
          busy={batchBusy}
          onSelectAllSessions={toggleSelectAll}
          onSelectAllGroups={toggleSelectAllGroups}
          onPin={() => void bulkPin(true)}
          onUnpin={() => void bulkPin(false)}
          onMove={bulkMove}
          onDelete={() => void bulkDelete()}
          onRenameGroups={bulkRenameGroups}
          onMoveGroupContents={bulkMoveGroupContents}
          onDeleteGroups={bulkDeleteGroups}
          onExit={exitBatchMode}
          groups={projects.map((project) => ({
            id: project.project_id,
            name: project.name,
          }))}
        />
      ) : (
        <div className={styles.navGroupManageRow}>
          {batchMode ? (
            <button
              type="button"
              className={styles.navBatchManageButton}
              onClick={() =>
                batchTarget === "groups"
                  ? toggleSelectAllGroups()
                  : toggleSelectAll()
              }
            >
              {t("chat.batchSelectAll", "全选")}
            </button>
          ) : null}
          {view === "grouped" && !batchMode ? (
            <Dropdown
              menu={{ items: projectMenu }}
              trigger={["click"]}
              placement="bottomLeft"
            >
              <button
                type="button"
                className={styles.navGroupAddButton}
                aria-label={t("chat.projectCreate", "新建分组")}
              >
                <FolderPlus size={13} strokeWidth={2} aria-hidden />
                <span>{t("chat.projectCreate", "新建分组")}</span>
              </button>
            </Dropdown>
          ) : null}
          <button
            type="button"
            className={styles.navBatchManageButton}
            aria-label={
              batchMode
                ? t("chat.batchExit", "退出批量管理")
                : t("chat.batchManage", "批量管理")
            }
            onClick={() => (batchMode ? exitBatchMode() : setBatchMode(true))}
          >
            <ListChecks size={13} strokeWidth={2} aria-hidden />
            <span>
              {batchMode
                ? t("chat.batchDone", "完成")
                : t("chat.batchManage", "批量管理")}
            </span>
          </button>
        </div>
      )}

      {view === "recent" ? (
        <div className={styles.sessionItems}>
          {recentBuckets.length === 0
            ? empty
            : recentBuckets.map((bucket) => (
                <section key={bucket.id} className={styles.navBucket}>
                  <div className={styles.navBucketLabel}>{bucket.label}</div>
                  {bucket.entries.map((entry) => (
                    <SessionRow
                      key={`${entry.agent.agent_id}:${entry.session.id}`}
                      entry={entry}
                      actions={sessionActions}
                      selection={selection}
                    />
                  ))}
                </section>
              ))}
        </div>
      ) : (
        <div className={styles.sessionItems}>
          {showEmptyHint ? empty : null}
          {showGroupRows &&
            groupedBuckets.map((section) => {
            const collapsed = collapsedGroups.has(section.id);
            const groupSelected = selection
              ? selection.selectedGroups.has(section.id)
              : false;
            return (
              <section
                key={section.id}
                className={cx(
                  styles.navBucket,
                  section.id === "__ungrouped__" && styles.navUngroupedBucket,
                )}
              >
                <div className={styles.navGroupHeaderRow}>
                  {selection && section.project ? (
                    <span className={styles.batchCheckboxSlot}>
                      <input
                        type="checkbox"
                        className={styles.batchCheckbox}
                        checked={groupSelected}
                        aria-label={t("chat.batchSelectGroup", "选择分组")}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => selection.toggleGroup(section.id)}
                      />
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className={styles.navGroupHeader}
                    aria-expanded={!collapsed}
                    onClick={() => {
                      if (selection && section.project) {
                        selection.toggleGroup(section.id);
                        return;
                      }
                      toggleGroup(section.id);
                    }}
                  >
                    <span className={styles.navBucketLabel}>
                      {section.icon === "folder" ? (
                        collapsed ? (
                          <Folder size={13} aria-hidden />
                        ) : (
                          <FolderOpen size={13} aria-hidden />
                        )
                      ) : null}
                      {section.label}
                      <span className={styles.projectCount}>{section.entries.length}</span>
                    </span>
                    {collapsed ? (
                      <ChevronRight size={13} aria-hidden />
                    ) : (
                      <ChevronDown size={13} aria-hidden />
                    )}
                  </button>
                  {section.project && !selection ? (
                    <Dropdown
                      menu={{ items: groupMenu(section.project) }}
                      trigger={["click"]}
                      placement="bottomRight"
                    >
                      <button
                        type="button"
                        className={styles.navGroupMore}
                        aria-label={t("chat.projectManage", "管理分组")}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <MoreHorizontal size={14} aria-hidden />
                      </button>
                    </Dropdown>
                  ) : null}
                </div>
                {!collapsed ? (
                  <div className={styles.navGroupItems}>
                    {section.entries.map((entry) => (
                      <SessionRow
                        key={`${entry.agent.agent_id}:${entry.session.id}`}
                        entry={entry}
                        actions={sessionActions}
                        selection={selection}
                      />
                    ))}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      )}

      <Modal
        open={editor !== null}
        title={
          editor?.mode === "rename"
            ? t("chat.projectRenameTitle", "重命名分组")
            : editor?.mode === "bulkRename"
              ? t("chat.batchGroupRenameTitle", "批量重命名分组")
              : t("chat.projectCreateTitle", "新建项目分组")
        }
        okText={t("common.confirm", "确认")}
        cancelText={t("common.cancel", "取消")}
        confirmLoading={saving}
        onCancel={() => {
          setEditor(null);
          setDraftName("");
        }}
        onOk={() => void saveEditor()}
      >
        <Input
          autoFocus
          value={draftName}
          maxLength={64}
          placeholder={t("chat.projectNamePlaceholder", "输入分组名称")}
          onChange={(e) => setDraftName(e.target.value)}
          onPressEnter={() => void saveEditor()}
        />
      </Modal>
    </div>
  );
}
