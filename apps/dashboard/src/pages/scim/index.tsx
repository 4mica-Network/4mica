import { Button, EmptyState, Tag } from "@4mica/ui";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import {
  selectActiveOrganization,
  selectCan,
} from "@stores/organization/selector";
import {
  ORGANIZATION_ROLE,
  type OrganizationRole,
  PERMISSION,
} from "@stores/organization/type";
import {
  fetchSecurity,
  runSecurityOp,
  securityPendingKeys,
  selectIsSecurityPending,
  selectSecurityCollection,
} from "@stores/security";
import type {
  CustomRole,
  RevealedSecuritySecret,
  ScimGroup,
  ScimToken,
} from "@stores/security/type";
import { formatDate } from "@utils/format";
import { KeySquare, Plus, UsersRound } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmAction } from "@/components/ConfirmAction";
import { Select, TextInput } from "@/components/form";
import { ListCard, ListItem } from "@/components/ListCard";
import { SectionCard } from "@/components/layout";
import { PageSpinner } from "@/components/PageSpinner";
import { OneTimeSecret, Unavailable } from "@/components/SecurityNotice";
import { SettingsPage } from "@/components/SettingsPage";
import { useEphemeralSecret } from "@/hooks/useEphemeralSecret";
import { ROLES } from "@/pages/team/roles";
import { CreateScimTokenModal } from "./CreateScimTokenModal";

const NONE = "none";
const CUSTOM = "custom:";

export const mappingValue = (group: {
  role: OrganizationRole | null;
  customRoleId: string | null;
}) =>
  group.customRoleId ? `${CUSTOM}${group.customRoleId}` : (group.role ?? NONE);

export const mappingFromValue = (value: string) =>
  value.startsWith(CUSTOM)
    ? { role: null, customRoleId: value.slice(CUSTOM.length) }
    : value === NONE
      ? { role: null, customRoleId: null }
      : { role: value as OrganizationRole, customRoleId: null };

function TokenRow({ token }: { token: ScimToken }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isRevoking = useAppSelector(
    selectIsSecurityPending(
      securityPendingKeys.op("revokeScimToken", token.id),
    ),
  );

  return (
    <ListItem
      data-testid={`scim-token-${token.id}`}
      title={token.name}
      tag={
        token.revokedAt && (
          <Tag size="sm" variant="error">
            {t("security.scim.revoked")}
          </Tag>
        )
      }
      hint={t("security.scim.tokenMeta", {
        created: formatDate(token.createdAt),
        used: formatDate(token.lastUsedAt),
      })}
      actions={
        !token.revokedAt && (
          <ConfirmAction
            title={t("security.scim.revokeTitle", { name: token.name })}
            description={t("security.scim.revokeBody")}
            confirmLabel={t("security.scim.revoke")}
            onConfirm={() =>
              dispatch(runSecurityOp({ op: "revokeScimToken", id: token.id }))
            }
          >
            <Button
              type="button"
              size="sm"
              intent="ghost"
              className="btn-no-lift"
              loading={isRevoking}
              data-testid={`scim-token-revoke-${token.id}`}
            >
              {t("security.scim.revoke")}
            </Button>
          </ConfirmAction>
        )
      }
    />
  );
}

function Tokens() {
  const { t } = useTranslation();
  const tokens = useAppSelector(selectSecurityCollection("scimTokens"));
  const { secret, reveal, clear } =
    useEphemeralSecret<RevealedSecuritySecret>();
  const [creating, setCreating] = useState(false);

  return (
    <SectionCard
      title={t("security.scim.tokensTitle")}
      description={t("security.scim.tokensDescription")}
      action={
        <Button
          type="button"
          intent="invert"
          size="sm"
          className="btn-no-lift"
          icon={<Plus aria-hidden="true" className="h-4 w-4" />}
          onClick={() => setCreating(true)}
          data-testid="scim-token-new"
        >
          {t("security.scim.newToken")}
        </Button>
      }
    >
      {secret?.kind === "scimToken" && (
        <OneTimeSecret
          title={t("security.scim.secretTitle")}
          values={[
            { label: t("security.scim.baseUrl"), value: secret.baseUrl },
            { label: t("security.scim.token"), value: secret.secret },
          ]}
          onDismiss={clear}
          data-testid="scim-secret"
        />
      )}

      {tokens.status !== "loaded" ? (
        <PageSpinner />
      ) : tokens.items.length === 0 ? (
        <EmptyState
          variant="plain"
          size="sm"
          icon={<KeySquare className="h-5 w-5" />}
          title={t("security.scim.tokensEmpty")}
          data-testid="scim-tokens-empty"
        />
      ) : (
        <ListCard data-testid="scim-tokens">
          {tokens.items.map((token) => (
            <TokenRow key={token.id} token={token} />
          ))}
        </ListCard>
      )}

      <CreateScimTokenModal
        isOpen={creating}
        onClose={() => setCreating(false)}
        onReveal={reveal}
      />
    </SectionCard>
  );
}

function GroupRow({
  group,
  customRoles,
}: {
  group: ScimGroup;
  customRoles: CustomRole[];
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isSaving = useAppSelector(
    selectIsSecurityPending(
      securityPendingKeys.op("updateScimGroup", group.id),
    ),
  );
  const [value, setValue] = useState(mappingValue(group));
  const [priority, setPriority] = useState(String(group.priority));

  useEffect(() => {
    setValue(mappingValue(group));
    setPriority(String(group.priority));
  }, [group]);

  const priorityValid = /^\d{1,4}$/.test(priority.trim());
  const dirty =
    value !== mappingValue(group) || priority.trim() !== String(group.priority);
  const options = [
    { value: NONE, title: t("security.scim.noMapping") },
    ...ROLES.filter((role) => role !== ORGANIZATION_ROLE.OWNER).map((role) => ({
      value: role,
      title: t(`organization.role.${role}`),
    })),
    ...customRoles.map((role) => ({
      value: `${CUSTOM}${role.id}`,
      title: t("security.scim.customRoleOption", { name: role.name }),
    })),
  ];

  return (
    <div
      className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
      data-testid={`scim-group-${group.id}`}
    >
      <div className="min-w-0 sm:pt-2">
        <p className="truncate font-medium text-ink-strong text-sm">
          {group.displayName}
        </p>
        <p className="mt-0.5 text-ink-muted text-xs">
          {t("security.roles.memberCount", { count: group.memberCount })}
        </p>
      </div>
      <div className="flex shrink-0 items-start gap-2">
        <div className="w-44">
          <Select
            id={`scim-group-role-${group.id}`}
            aria-label={t("security.scim.mapping", {
              name: group.displayName,
            })}
            value={value}
            options={options}
            onChange={setValue}
          />
        </div>
        <div className="w-20">
          <TextInput
            id={`scim-group-priority-${group.id}`}
            aria-label={t("security.scim.priority")}
            inputMode="numeric"
            value={priority}
            error={
              priorityValid ? undefined : t("security.scim.priorityInvalid")
            }
            onChange={setPriority}
          />
        </div>
        <Button
          type="button"
          size="sm"
          intent="invert"
          className="btn-no-lift py-2.5"
          loading={isSaving}
          disabled={!dirty || !priorityValid}
          onClick={() =>
            dispatch(
              runSecurityOp({
                op: "updateScimGroup",
                id: group.id,
                data: {
                  ...mappingFromValue(value),
                  priority: Number(priority.trim()),
                },
              }),
            )
          }
          data-testid={`scim-group-save-${group.id}`}
        >
          {t("security.save")}
        </Button>
      </div>
    </div>
  );
}

function Groups() {
  const { t } = useTranslation();
  const groups = useAppSelector(selectSecurityCollection("scimGroups"));
  const roles = useAppSelector(selectSecurityCollection("roles"));

  return (
    <SectionCard
      title={t("security.scim.groupsTitle")}
      description={t("security.scim.groupsDescription")}
    >
      {groups.status !== "loaded" ? (
        <PageSpinner />
      ) : groups.items.length === 0 ? (
        <EmptyState
          variant="plain"
          size="sm"
          icon={<UsersRound className="h-5 w-5" />}
          title={t("security.scim.groupsEmpty")}
          data-testid="scim-groups-empty"
        />
      ) : (
        <ListCard data-testid="scim-groups">
          {groups.items.map((group) => (
            <GroupRow key={group.id} group={group} customRoles={roles.items} />
          ))}
        </ListCard>
      )}
    </SectionCard>
  );
}

export function ScimSettings() {
  const dispatch = useAppDispatch();
  const organization = useAppSelector(selectActiveOrganization);
  const canManage = useAppSelector(selectCan(PERMISSION.SECURITY_MANAGE));
  const available = canManage && !organization?.personal;

  useEffect(() => {
    if (available) {
      dispatch(fetchSecurity("scimTokens"));
      dispatch(fetchSecurity("scimGroups"));
      dispatch(fetchSecurity("roles"));
    }
  }, [dispatch, available]);

  return (
    <SettingsPage
      titleKey="page.settings.scim.title"
      descriptionKey="page.settings.scim.description"
    >
      {available ? (
        <>
          <Tokens />
          <Groups />
        </>
      ) : (
        <Unavailable
          personal={Boolean(organization?.personal)}
          testId="scim-unavailable"
        />
      )}
    </SettingsPage>
  );
}
