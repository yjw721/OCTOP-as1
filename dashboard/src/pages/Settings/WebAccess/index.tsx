import { useCallback, useEffect, useRef, useState } from "react";
import { Switch, Tooltip } from "antd";
import { Globe, Info, ShieldOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import cx from "classnames";
import { message as antMessage } from "../../../utils/antdMessage";
import { apiErrorMessage } from "../../../utils/apiError";
import {
  webAccessApi,
  type WebAccessPolicy,
} from "../../../api/modules/webAccess";
import styles from "./index.module.less";

/**
 * The single control point for every networking capability.
 *
 * The chat surface deliberately exposes no networking toggles of its own —
 * everything is governed here, persisted server-side, and applied to running
 * agents on the next turn.
 */
export default function WebAccessPanel() {
  const { t } = useTranslation();
  const [policy, setPolicy] = useState<WebAccessPolicy | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // ``t`` is not stable across renders (react-i18next re-creates it when the
  // language changes). Keeping it in a ref lets ``load`` stay referentially
  // stable, so the mount effect below does not re-fire and overwrite the
  // freshly saved policy with the server default on every render.
  const tRef = useRef(t);
  tRef.current = t;

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const next = await webAccessApi.get();
      setPolicy(next);
    } catch (error) {
      antMessage.error(
        apiErrorMessage(error, tRef.current("advancedSettings.webAccess.loadFailed")),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const persist = useCallback(
    async (next: {
      enabled: boolean;
      search_enabled: boolean;
      browser_enabled: boolean;
    }) => {
      setSaving(true);
      try {
        const saved = await webAccessApi.update(next);
        setPolicy(saved);
        antMessage.success(t("advancedSettings.webAccess.saved"));
      } catch (error) {
        antMessage.error(
          apiErrorMessage(error, t("advancedSettings.webAccess.saveFailed")),
        );
        await load();
      } finally {
        setSaving(false);
      }
    },
    [load, t],
  );

  if (loading || !policy) {
    return null;
  }

  const update = (patch: Partial<WebAccessPolicy>) => {
    const next = {
      enabled: patch.enabled ?? policy.enabled,
      search_enabled: patch.search_enabled ?? policy.search_enabled,
      browser_enabled: patch.browser_enabled ?? policy.browser_enabled,
    };
    void persist(next);
  };

  const blocked = policy.blocked_tools ?? [];

  return (
    <section
      className={cx(styles.panel, !policy.enabled && styles.panelDisabled)}
      data-testid="web-access-panel"
    >
      <div className={styles.head}>
        <span className={styles.headIcon} aria-hidden>
          {policy.enabled ? <Globe size={18} /> : <ShieldOff size={18} />}
        </span>
        <div className={styles.headBody}>
          <div className={styles.headTitleRow}>
            <h3 className={styles.headTitle}>
              {t("advancedSettings.webAccess.title")}
            </h3>
            <Switch
              checked={policy.enabled}
              loading={saving}
              aria-label={t("advancedSettings.webAccess.masterLabel")}
              onChange={(checked) => update({ enabled: checked })}
            />
          </div>
          <p className={styles.headDesc}>
            {t("advancedSettings.webAccess.desc")}
          </p>
          <p className={styles.scope}>
            <Info size={13} aria-hidden />
            <span>{t("advancedSettings.webAccess.scope", { scope: policy.scope })}</span>
          </p>
        </div>
      </div>

      <div className={styles.rules}>
        <div
          className={cx(
            styles.rule,
            !policy.enabled && styles.ruleDisabled,
          )}
        >
          <div className={styles.ruleBody}>
            <p className={styles.ruleTitle}>
              {t("advancedSettings.webAccess.searchLabel")}
            </p>
            <p className={styles.ruleDesc}>
              {t("advancedSettings.webAccess.searchHint")}
            </p>
          </div>
          <Tooltip
            title={
              policy.enabled
                ? undefined
                : t("advancedSettings.webAccess.masterOffHint")
            }
          >
            <Switch
              checked={policy.enabled && policy.search_enabled}
              disabled={!policy.enabled}
              aria-label={t("advancedSettings.webAccess.searchLabel")}
              onChange={(checked) => update({ search_enabled: checked })}
            />
          </Tooltip>
        </div>

        <div
          className={cx(
            styles.rule,
            !policy.enabled && styles.ruleDisabled,
          )}
        >
          <div className={styles.ruleBody}>
            <p className={styles.ruleTitle}>
              {t("advancedSettings.webAccess.browserLabel")}
            </p>
            <p className={styles.ruleDesc}>
              {t("advancedSettings.webAccess.browserHint")}
            </p>
          </div>
          <Tooltip
            title={
              policy.enabled
                ? undefined
                : t("advancedSettings.webAccess.masterOffHint")
            }
          >
            <Switch
              checked={policy.enabled && policy.browser_enabled}
              disabled={!policy.enabled}
              aria-label={t("advancedSettings.webAccess.browserLabel")}
              onChange={(checked) => update({ browser_enabled: checked })}
            />
          </Tooltip>
        </div>
      </div>

      <div className={styles.footer}>
        <span
          className={cx(
            styles.state,
            policy.enabled ? styles.stateOn : styles.stateOff,
          )}
        >
          {policy.enabled
            ? t("advancedSettings.webAccess.stateOn")
            : t("advancedSettings.webAccess.stateOff")}
        </span>
        {blocked.length > 0 ? (
          <p className={styles.blocked}>
            {t("advancedSettings.webAccess.blockedTools", {
              tools: blocked.join("、"),
            })}
          </p>
        ) : null}
      </div>
    </section>
  );
}
