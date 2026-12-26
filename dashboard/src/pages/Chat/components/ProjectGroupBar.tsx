import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dropdown, Input, Modal, Space, Tooltip } from "antd";
import type { MenuProps } from "antd";
import {
  ChevronDown,
  Folder,
  FolderOpen,
  FolderPlus,
  Layers3,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import {
  chatProjectApi,
  type ChatProject,
  type ChatProjectList,
} from "../../../api/modules/chatProject";
import { apiErrorMessage } from "../../../utils/apiError";
import { message as antMessage } from "../../../utils/antdMessage";
import styles from "../index.module.less";

/** Filter value: undefined = all conversations, string = group id, "__ungrouped__" = no group. */
export type ProjectFilter = string | undefined;

export const UNGROUPED_FILTER = "__ungrouped__";

interface ProjectGroupBarProps {
  value: ProjectFilter;
  onChange: (next: ProjectFilter) => void;
  /** Ask the parent to reload conversations after a group change. */
  onChanged?: () => void;
  /** Ask the parent to reassign the currently active thread to a group. */
  onAssignActive?: (projectId: string | null) => void;
  activeThreadId?: string | null;
}

type EditorState =
  | { mode: "create" }
  | { mode: "rename"; project: ChatProject }
  | null;

export default function ProjectGroupBar({
  value,
  onChange,
  onChanged,
  onAssignActive,
  activeThreadId,
}: ProjectGroupBarProps) {
  const { t } = useTranslation();
  const [data, setData] = useState<ChatProjectList>({
    projects: [],
    ungrouped_count: 0,
  });
  const [loading, setLoading] = useState(false);
  const [editor, setEditor] = useState<EditorState>(null);
  const [draftName, setDraftName] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await chatProjectApi.list();
      setData(next);
    } catch (error) {
      antMessage.error(
        apiErrorMessage(error, t("chat.projectLoadFailed", "加载项目分组失败"), t),
      );
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const currentLabel = useMemo(() => {
    if (value === UNGROUPED_FILTER) {
      return t("chat.projectUngrouped", "未分组");
    }
    if (!value) return t("chat.projectAll", "全部对话");
    const project = data.projects.find((p) => p.project_id === value);
    return project?.name ?? t("chat.projectMissing", "已删除的分组");
  }, [value, data.projects, t]);

  const handleSaveEditor = useCallback(async () => {
    const name = draftName.trim();
    if (!name) {
      antMessage.warning(t("chat.projectNameRequired", "请输入分组名称"));
      return;
    }
    setSaving(true);
    try {
      if (editor?.mode === "rename") {
        await chatProjectApi.update(editor.project.project_id, { name });
        antMessage.success(t("chat.projectRenamed", "分组已重命名"));
      } else {
        const created = await chatProjectApi.create({ name });
        antMessage.success(t("chat.projectCreated", "分组已创建"));
        if (created?.project_id) onChange(created.project_id);
      }
      setEditor(null);
      setDraftName("");
      await load();
      onChanged?.();
    } catch (error) {
      antMessage.error(
        apiErrorMessage(error, t("chat.projectSaveFailed", "保存分组失败"), t),
      );
    } finally {
      setSaving(false);
    }
  }, [draftName, editor, load, onChange, onChanged, t]);

  const handleDelete = useCallback(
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
            if (value === project.project_id) onChange(undefined);
            await load();
            onChanged?.();
          } catch (error) {
            antMessage.error(
              apiErrorMessage(error, t("chat.projectDeleteFailed", "删除分组失败"), t),
            );
            throw error;
          }
        },
      });
    },
    [load, onChange, onChanged, t, value],
  );

  const items = useMemo<MenuProps["items"]>(() => {
    const groupItems: MenuProps["items"] = [
      {
        key: "all",
        label: t("chat.projectAll", "全部对话"),
        onClick: () => onChange(undefined),
      },
      {
        key: "ungrouped",
        label: (
          <Space size={6}>
            <span>{t("chat.projectUngrouped", "未分组")}</span>
            <span className={styles.projectCount}>
              {data.ungrouped_count}
            </span>
          </Space>
        ),
        onClick: () => onChange(UNGROUPED_FILTER),
      },
      { type: "divider" },
    ];
    for (const project of data.projects) {
      groupItems.push({
        key: project.project_id,
        label: (
          <div className={styles.projectMenuRow}>
            <span className={styles.projectMenuName}>
              <Folder size={13} style={{ marginRight: 6 }} />
              {project.name}
            </span>
            <span className={styles.projectMenuActions}>
              <Tooltip title={t("chat.projectAssignActive", "将当前对话移入此分组")}>
                <Button
                  type="text"
                  size="small"
                  icon={<FolderOpen size={13} />}
                  disabled={!activeThreadId}
                  onClick={(e) => {
                    e.stopPropagation();
                    onAssignActive?.(project.project_id);
                  }}
                />
              </Tooltip>
              <Tooltip title={t("chat.projectRename", "重命名")}>
                <Button
                  type="text"
                  size="small"
                  icon={<Pencil size={13} />}
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditor({ mode: "rename", project });
                    setDraftName(project.name);
                  }}
                />
              </Tooltip>
              <Tooltip title={t("chat.projectDelete", "删除")}>
                <Button
                  type="text"
                  size="small"
                  danger
                  icon={<Trash2 size={13} />}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDelete(project);
                  }}
                />
              </Tooltip>
            </span>
          </div>
        ),
        onClick: () => onChange(project.project_id),
      });
    }
    groupItems.push({ type: "divider" });
    groupItems.push({
      key: "create",
      label: (
        <Space size={6}>
          <Plus size={13} />
          {t("chat.projectCreate", "新建分组")}
        </Space>
      ),
      onClick: () => {
        setEditor({ mode: "create" });
        setDraftName("");
      },
    });
    if (activeThreadId && value && value !== UNGROUPED_FILTER) {
      groupItems.push({
        key: "unassign-active",
        label: t("chat.projectMoveActiveToUngrouped", "将当前对话移到未分组"),
        onClick: () => onAssignActive?.(null),
      });
    }
    return groupItems;
  }, [data.projects, data.ungrouped_count, activeThreadId, value, handleDelete, onChange, onAssignActive, t]);

  return (
    <div className={styles.projectBar} data-testid="chat-project-bar">
      <Dropdown menu={{ items }} trigger={["click"]} placement="bottomLeft">
        <button type="button" className={styles.projectTrigger} disabled={loading}>
          <Layers3 size={14} style={{ marginRight: 6 }} />
          <span className={styles.projectTriggerLabel}>{currentLabel}</span>
          <ChevronDown size={13} style={{ marginLeft: 4 }} />
        </button>
      </Dropdown>
      <Tooltip title={t("chat.projectCreate", "新建分组")}>
        <Button
          type="text"
          size="small"
          icon={<FolderPlus size={14} />}
          className={styles.projectAddButton}
          onClick={() => {
            setEditor({ mode: "create" });
            setDraftName("");
          }}
        />
      </Tooltip>

      <Modal
        open={editor !== null}
        title={
          editor?.mode === "rename"
            ? t("chat.projectRenameTitle", "重命名分组")
            : t("chat.projectCreateTitle", "新建项目分组")
        }
        okText={t("common.confirm", "确认")}
        cancelText={t("common.cancel", "取消")}
        confirmLoading={saving}
        onCancel={() => {
          setEditor(null);
          setDraftName("");
        }}
        onOk={() => void handleSaveEditor()}
      >
        <Input
          autoFocus
          value={draftName}
          maxLength={64}
          placeholder={t("chat.projectNamePlaceholder", "输入分组名称")}
          onChange={(e) => setDraftName(e.target.value)}
          onPressEnter={() => void handleSaveEditor()}
        />
      </Modal>
    </div>
  );
}
