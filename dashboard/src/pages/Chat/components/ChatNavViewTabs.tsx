import { FolderTree, History } from "lucide-react";
import cx from "classnames";
import { useTranslation } from "react-i18next";
import type { ChatNavView } from "../utils/chatNavView";
import styles from "../index.module.less";

const VIEW_META: Record<
  ChatNavView,
  { key: string; fallback: string; icon: typeof History }
> = {
  recent: {
    key: "chat.navViewRecent",
    fallback: "最近",
    icon: History,
  },
  grouped: {
    key: "chat.navViewGrouped",
    fallback: "分组",
    icon: FolderTree,
  },
};

const VIEW_ORDER: readonly ChatNavView[] = ["recent", "grouped"];

/** WorkBuddy-style view switch under the chat nav search box. */
export default function ChatNavViewTabs({
  value,
  onChange,
}: {
  value: ChatNavView;
  onChange: (view: ChatNavView) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles.sessionScopeTabs} role="tablist">
      {VIEW_ORDER.map((view) => {
        const meta = VIEW_META[view];
        const Icon = meta.icon;
        const selected = value === view;
        return (
          <button
            key={view}
            type="button"
            role="tab"
            aria-selected={selected}
            className={cx(
              styles.sessionScopeTab,
              selected && styles.sessionScopeTabActive,
            )}
            onClick={() => onChange(view)}
          >
            <Icon size={13} strokeWidth={2} aria-hidden />
            <span>{t(meta.key, meta.fallback)}</span>
          </button>
        );
      })}
    </div>
  );
}
