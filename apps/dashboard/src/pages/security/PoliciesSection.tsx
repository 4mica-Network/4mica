import { Button, EmptyState } from "@4mica/ui";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import {
  fetchSecuritySettings,
  saveSecuritySettings,
  securityPendingKeys,
  selectIsSecurityPending,
  selectSecurityFailure,
  selectSecuritySettings,
  selectSecuritySettingsStatus,
} from "@stores/security";
import { TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingRow, SwitchCard, TextInput } from "@/components/form";
import { IpAllowlistField } from "@/components/IpAllowlistField";
import { SectionCard, SectionFooter } from "@/components/layout";
import { PageSpinner } from "@/components/PageSpinner";
import {
  draftFromSecurity,
  type PoliciesDraft,
  toSecuritySettings,
  validatePolicies,
  withEntry,
} from "./policies";

const SIGN_IN_FIELDS = ["sessionMaxAgeHours", "reauthWindowMinutes"] as const;
const NETWORK_FIELDS = ["ipAllowlist", "enforceIpAllowlistForApiKeys"] as const;

type Fields = readonly (keyof PoliciesDraft)[];

const pick = (draft: PoliciesDraft, fields: Fields) =>
  Object.fromEntries(fields.map((field) => [field, draft[field]]));

function PolicyCard({
  title,
  description,
  fields,
  draft,
  initial,
  errors,
  canManage,
  onReset,
  saveTestId,
  children,
}: {
  title: string;
  description: string;
  fields: Fields;
  draft: PoliciesDraft;
  initial: PoliciesDraft;
  errors: Partial<Record<keyof PoliciesDraft, string>>;
  canManage: boolean;
  onReset: (values: Partial<PoliciesDraft>) => void;
  saveTestId: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isSaving = useAppSelector(
    selectIsSecurityPending(securityPendingKeys.settings),
  );
  const isDirty =
    JSON.stringify(pick(draft, fields)) !==
    JSON.stringify(pick(initial, fields));
  const invalid = fields.some((field) => errors[field]);

  return (
    <SectionCard title={title} description={description}>
      {children}
      {canManage && (
        <SectionFooter>
          <Button
            type="button"
            intent="ghost"
            size="sm"
            disabled={!isDirty || isSaving}
            onClick={() => onReset(pick(initial, fields))}
          >
            {t("security.discard")}
          </Button>
          <Button
            type="button"
            intent="invert"
            size="sm"
            className="btn-no-lift min-w-20 text-sm"
            loading={isSaving}
            disabled={!isDirty || invalid}
            onClick={() =>
              dispatch(
                saveSecuritySettings(
                  toSecuritySettings({ ...initial, ...pick(draft, fields) }),
                ),
              )
            }
            data-testid={saveTestId}
          >
            {t("security.save")}
          </Button>
        </SectionFooter>
      )}
    </SectionCard>
  );
}

export function PoliciesSection({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const settings = useAppSelector(selectSecuritySettings);
  const status = useAppSelector(selectSecuritySettingsStatus);
  const failure = useAppSelector(
    selectSecurityFailure(securityPendingKeys.settings),
  );
  const [draft, setDraft] = useState<PoliciesDraft | null>(null);
  const isSaving = useAppSelector(
    selectIsSecurityPending(securityPendingKeys.settings),
  );

  useEffect(() => {
    if (settings) {
      setDraft(draftFromSecurity(settings));
    }
  }, [settings]);

  if (status === "failed" && !settings) {
    return (
      <EmptyState
        icon={<TriangleAlert className="h-5 w-5" />}
        title={t("security.loadFailed")}
        action={{
          label: t("security.retry"),
          onClick: () => dispatch(fetchSecuritySettings()),
        }}
        data-testid="policies-error"
      />
    );
  }
  if (!settings || !draft) {
    return <PageSpinner />;
  }

  const set = <K extends keyof PoliciesDraft>(
    key: K,
    value: PoliciesDraft[K],
  ) =>
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  const reset = (values: Partial<PoliciesDraft>) =>
    setDraft((current) => (current ? { ...current, ...values } : current));
  const errors = validatePolicies(draft, t);
  const initial = draftFromSecurity(settings);
  const currentIp =
    failure?.code === "would_lock_out" && typeof failure.detail.ip === "string"
      ? failure.detail.ip
      : null;
  const shared = { draft, initial, errors, canManage, onReset: reset };

  return (
    <div className="flex flex-col gap-6" data-testid="security-policies">
      <SwitchCard
        id="policies-mfa"
        title={t("security.policies.requireMfa")}
        description={t("security.policies.requireMfaHint")}
        checked={initial.requireMfa}
        disabled={!canManage || isSaving}
        isSaving={isSaving}
        onToggle={(on) =>
          dispatch(
            saveSecuritySettings(
              toSecuritySettings({ ...initial, requireMfa: on }),
            ),
          )
        }
      />

      <PolicyCard
        {...shared}
        title={t("security.policies.signIn")}
        description={t("security.policies.signInHint")}
        fields={SIGN_IN_FIELDS}
        saveTestId="policies-sign-in-save"
      >
        <div className="flex flex-col gap-5">
          <SettingRow
            title={t("security.policies.sessionMaxAge")}
            description={t("security.policies.sessionMaxAgeHint")}
            htmlFor="policies-session-age"
            error={errors.sessionMaxAgeHours}
          >
            <TextInput
              id="policies-session-age"
              inputMode="numeric"
              value={draft.sessionMaxAgeHours}
              placeholder={t("security.policies.noLimit")}
              disabled={!canManage}
              onChange={(value) => set("sessionMaxAgeHours", value)}
            />
          </SettingRow>
          <SettingRow
            title={t("security.policies.reauthWindow")}
            description={t("security.policies.reauthWindowHint")}
            htmlFor="policies-reauth-window"
            error={errors.reauthWindowMinutes}
          >
            <TextInput
              id="policies-reauth-window"
              inputMode="numeric"
              value={draft.reauthWindowMinutes}
              disabled={!canManage}
              onChange={(value) => set("reauthWindowMinutes", value)}
            />
          </SettingRow>
        </div>
      </PolicyCard>

      <PolicyCard
        {...shared}
        title={t("security.policies.network")}
        description={t("security.policies.networkHint")}
        fields={NETWORK_FIELDS}
        saveTestId="policies-save"
      >
        <div className="flex flex-col">
          <IpAllowlistField
            id="policies-ip-allowlist"
            title={t("security.policies.ipAllowlist")}
            description={t("security.policies.ipAllowlistHint")}
            value={draft.ipAllowlist}
            disabled={!canManage}
            onChange={(value) => set("ipAllowlist", value)}
          />
          {currentIp && (
            <div
              role="alert"
              className="mt-2 flex flex-col gap-2 rounded-lg bg-warning/10 px-3 py-2 text-ink-body text-sm sm:flex-row sm:items-center sm:justify-between"
              data-testid="policies-would-lock-out"
            >
              <p>{t("security.policies.currentIp", { ip: currentIp })}</p>
              <Button
                type="button"
                size="sm"
                intent="invert"
                className="btn-no-lift"
                onClick={() =>
                  set("ipAllowlist", withEntry(draft.ipAllowlist, currentIp))
                }
                data-testid="policies-add-ip"
              >
                {t("security.policies.addMyIp")}
              </Button>
            </div>
          )}
        </div>
        <SwitchCard
          id="policies-api-keys"
          title={t("security.policies.enforceForApiKeys")}
          description={t("security.policies.enforceForApiKeysHint")}
          checked={draft.enforceIpAllowlistForApiKeys}
          disabled={!canManage}
          onToggle={(on) => set("enforceIpAllowlistForApiKeys", on)}
        />
      </PolicyCard>
    </div>
  );
}
