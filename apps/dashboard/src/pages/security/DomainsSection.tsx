import { Button, EmptyState, Modal, Tag } from "@4mica/ui";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import {
  ORGANIZATION_ROLE,
  type OrganizationRole,
} from "@stores/organization/type";
import {
  clearSecurityFailure,
  fetchSecurity,
  runSecurityOp,
  securityPendingKeys,
  selectIsSecurityPending,
  selectSecurityCollection,
  selectSecurityFailure,
} from "@stores/security";
import type { OrganizationDomain } from "@stores/security/type";
import { Globe, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmAction } from "@/components/ConfirmAction";
import { FieldRow, Select, TextInput } from "@/components/form";
import { ListCard, ListItem } from "@/components/ListCard";
import { SectionCard } from "@/components/layout";
import { PageSpinner } from "@/components/PageSpinner";
import { Spinner } from "@/components/Spinner";
import { useOnSuccess } from "@/hooks/useOnSuccess";
import { ROLES } from "@/pages/team/roles";
import { CopyValue, Inset, ToggleRow } from "./parts";

export const AUTO_JOIN_ROLES = ROLES.filter(
  (role) => role !== ORGANIZATION_ROLE.OWNER,
);

const DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

export const isValidDomain = (value: string): boolean =>
  DOMAIN_PATTERN.test(value) && !/^[\d.]+$/.test(value);

export function RoleSelect({
  id,
  label,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: OrganizationRole;
  disabled?: boolean;
  onChange: (role: OrganizationRole) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="w-36">
      <Select
        id={id}
        aria-label={label}
        value={value}
        disabled={disabled}
        options={AUTO_JOIN_ROLES.map((role) => ({
          value: role,
          title: t(`organization.role.${role}`),
        }))}
        onChange={(role) =>
          role !== value && onChange(role as OrganizationRole)
        }
      />
    </div>
  );
}

function DomainRow({
  domain,
  canManage,
}: {
  domain: OrganizationDomain;
  canManage: boolean;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const verifyKey = securityPendingKeys.op("verifyDomain", domain.id);
  const isVerifying = useAppSelector(selectIsSecurityPending(verifyKey));
  const isUpdating = useAppSelector(
    selectIsSecurityPending(securityPendingKeys.op("updateDomain", domain.id)),
  );
  const isDeleting = useAppSelector(
    selectIsSecurityPending(securityPendingKeys.op("deleteDomain", domain.id)),
  );
  const verifyFailure = useAppSelector(selectSecurityFailure(verifyKey));
  const found = Array.isArray(verifyFailure?.detail.found)
    ? (verifyFailure.detail.found as unknown[]).map(String)
    : [];

  const update = (data: {
    autoJoin?: boolean;
    autoJoinRole?: OrganizationRole;
  }) => dispatch(runSecurityOp({ op: "updateDomain", id: domain.id, data }));

  return (
    <ListItem
      data-testid={`domain-row-${domain.id}`}
      title={domain.domain}
      tag={
        <Tag size="sm" variant={domain.verified ? "success" : "warning"}>
          {domain.verified
            ? t("security.domains.verified")
            : t("security.domains.unverified")}
        </Tag>
      }
      hint={domain.verified ? undefined : t("security.domains.recordHint")}
      actions={
        <>
          {(isUpdating || isDeleting) && (
            <Spinner size="sm" className="text-ink-subtle" />
          )}
          {canManage && !domain.verified && (
            <Button
              type="button"
              size="sm"
              intent="invert"
              className="btn-no-lift"
              loading={isVerifying}
              onClick={() =>
                dispatch(runSecurityOp({ op: "verifyDomain", id: domain.id }))
              }
              data-testid={`domain-verify-${domain.id}`}
            >
              {t("security.domains.verify")}
            </Button>
          )}
          {canManage && (
            <ConfirmAction
              title={t("security.domains.deleteTitle", {
                domain: domain.domain,
              })}
              description={t("security.domains.deleteBody")}
              onConfirm={() =>
                dispatch(runSecurityOp({ op: "deleteDomain", id: domain.id }))
              }
            >
              <Button
                type="button"
                size="sm"
                intent="ghost"
                className="btn-no-lift px-2"
                aria-label={t("security.domains.delete", {
                  domain: domain.domain,
                })}
                disabled={isDeleting}
                data-testid={`domain-delete-${domain.id}`}
              >
                <Trash2 aria-hidden="true" className="h-4 w-4" />
              </Button>
            </ConfirmAction>
          )}
        </>
      }
    >
      {!domain.verified && (
        <Inset data-testid={`domain-record-${domain.id}`}>
          <CopyValue
            label={t("security.domains.recordType")}
            value={domain.verificationRecord.type}
          />
          <CopyValue
            label={t("security.domains.recordName")}
            value={domain.verificationRecord.name}
          />
          <CopyValue
            label={t("security.domains.recordValue")}
            value={domain.verificationRecord.value}
          />
          {verifyFailure && (
            <div
              role="alert"
              className="pt-1 text-danger text-xs"
              data-testid={`domain-verify-failure-${domain.id}`}
            >
              <p>{verifyFailure.message}</p>
              {found.length > 0 && (
                <p className="mt-1 text-ink-muted">
                  {t("security.domains.found", { records: found.join(", ") })}
                </p>
              )}
            </div>
          )}
        </Inset>
      )}

      {domain.verified && (
        <ToggleRow
          title={t("security.domains.autoJoin")}
          description={t("security.domains.autoJoinHint", {
            domain: domain.domain,
          })}
          checked={domain.autoJoin}
          disabled={!canManage || isUpdating}
          onToggle={(autoJoin) => update({ autoJoin })}
          data-testid={`domain-autojoin-${domain.id}`}
          extra={
            <RoleSelect
              id={`domain-role-${domain.id}`}
              label={t("security.domains.autoJoinRole")}
              value={domain.autoJoinRole}
              disabled={!canManage || isUpdating || !domain.autoJoin}
              onChange={(autoJoinRole) => update({ autoJoinRole })}
            />
          }
        />
      )}
    </ListItem>
  );
}

function AddDomainModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const formId = useId();
  const key = securityPendingKeys.op("createDomain");
  const isAdding = useAppSelector(selectIsSecurityPending(key));
  const failure = useAppSelector(selectSecurityFailure(key));
  const [value, setValue] = useState("");
  const candidate = value.trim().toLowerCase();
  const invalid = candidate !== "" && !isValidDomain(candidate);

  useEffect(() => {
    if (isOpen) {
      setValue("");
      dispatch(clearSecurityFailure());
    }
  }, [isOpen, dispatch]);

  useOnSuccess(isAdding, failure !== null, onClose);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!candidate || invalid || isAdding) {
      return;
    }
    dispatch(runSecurityOp({ op: "createDomain", domain: candidate }));
  };

  return (
    <Modal
      closeLabel={t("modal.close")}
      isOpen={isOpen}
      onClose={onClose}
      title={t("security.domains.add")}
      description={t("security.domains.addDescription")}
      size="md"
      data-testid="security-domain-modal"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button
            intent="ghost"
            size="sm"
            onClick={onClose}
            disabled={isAdding}
          >
            {t("confirm.cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            intent="invert"
            size="sm"
            className="btn-no-lift min-w-24 text-sm"
            loading={isAdding}
            disabled={!candidate || invalid}
            data-testid="security-domain-add"
          >
            {t("security.domains.add")}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} noValidate>
        <FieldRow
          title={t("security.domains.inputLabel")}
          htmlFor="security-domain-input"
          required
        >
          <TextInput
            id="security-domain-input"
            placeholder={t("security.domains.placeholder")}
            value={value}
            autoFocus
            format="lowercase"
            error={invalid ? t("security.domains.invalid") : undefined}
            onChange={setValue}
          />
        </FieldRow>
      </form>
    </Modal>
  );
}

export function DomainsSection({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const domains = useAppSelector(selectSecurityCollection("domains"));
  const [adding, setAdding] = useState(false);

  return (
    <SectionCard
      title={t("security.domains.title")}
      description={t("security.domains.description")}
      data-testid="security-domains"
      action={
        canManage && (
          <Button
            type="button"
            size="sm"
            intent="invert"
            className="btn-no-lift"
            icon={<Plus aria-hidden="true" className="h-4 w-4" />}
            onClick={() => setAdding(true)}
            data-testid="security-domain-new"
          >
            {t("security.domains.add")}
          </Button>
        )
      }
    >
      {domains.status === "failed" ? (
        <EmptyState
          variant="plain"
          size="sm"
          title={t("security.loadFailed")}
          description={domains.error ?? undefined}
          action={{
            label: t("security.retry"),
            onClick: () => dispatch(fetchSecurity("domains")),
          }}
        />
      ) : domains.status !== "loaded" ? (
        <PageSpinner />
      ) : domains.items.length === 0 ? (
        <EmptyState
          variant="plain"
          size="sm"
          icon={<Globe className="h-5 w-5" />}
          title={t("security.domains.empty")}
          description={t("security.domains.emptyDescription")}
          data-testid="security-domains-empty"
        />
      ) : (
        <ListCard data-testid="security-domains-list">
          {domains.items.map((domain) => (
            <DomainRow key={domain.id} domain={domain} canManage={canManage} />
          ))}
        </ListCard>
      )}

      <AddDomainModal isOpen={adding} onClose={() => setAdding(false)} />
    </SectionCard>
  );
}
