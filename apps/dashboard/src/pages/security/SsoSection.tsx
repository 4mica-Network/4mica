import { Button, EmptyState, Tag } from "@4mica/ui";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import {
  fetchSecurity,
  runSecurityOp,
  securityPendingKeys,
  selectIsSecurityPending,
  selectSecurityCollection,
} from "@stores/security";
import type { SsoConnection, SsoConnectionUpdate } from "@stores/security/type";
import { Globe, KeyRound, Lock, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmAction } from "@/components/ConfirmAction";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Disclosure } from "@/components/Disclosure";
import { ListCard, ListItem } from "@/components/ListCard";
import { SectionCard } from "@/components/layout";
import { PageSpinner } from "@/components/PageSpinner";
import { Spinner } from "@/components/Spinner";
import { RoleSelect } from "./DomainsSection";
import { CopyValue, Inset, ToggleRow } from "./parts";
import { SsoConnectionModal } from "./SsoConnectionModal";

function ConnectionRow({ connection }: { connection: SsoConnection }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isUpdating = useAppSelector(
    selectIsSecurityPending(securityPendingKeys.op("updateSso", connection.id)),
  );
  const isDeleting = useAppSelector(
    selectIsSecurityPending(securityPendingKeys.op("deleteSso", connection.id)),
  );
  const [confirmEnforce, setConfirmEnforce] = useState(false);
  const busy = isUpdating || isDeleting;

  const update = (data: SsoConnectionUpdate) =>
    dispatch(runSecurityOp({ op: "updateSso", id: connection.id, data }));

  return (
    <ListItem
      data-testid={`sso-row-${connection.id}`}
      title={connection.name}
      tag={
        <>
          <Tag size="sm" variant={connection.active ? "success" : "neutral"}>
            {connection.active
              ? t("security.sso.active")
              : t("security.sso.inactive")}
          </Tag>
          {connection.enforced && (
            <Tag size="sm" variant="warning">
              {t("security.sso.enforced")}
            </Tag>
          )}
        </>
      }
      hint={`${t(`security.sso.provider.${connection.provider}.title`)} · ${connection.domain}`}
      actions={
        <>
          {busy && <Spinner size="sm" className="text-ink-subtle" />}
          <Button
            type="button"
            size="sm"
            intent={connection.active ? "ghost" : "invert"}
            className="btn-no-lift"
            disabled={busy}
            onClick={() =>
              update(
                connection.active
                  ? { active: false, enforced: false }
                  : { active: true },
              )
            }
            data-testid={`sso-toggle-${connection.id}`}
          >
            {connection.active
              ? t("security.sso.deactivate")
              : t("security.sso.activate")}
          </Button>
          <ConfirmAction
            title={t("security.sso.deleteTitle", { name: connection.name })}
            description={t("security.sso.deleteBody")}
            onConfirm={() =>
              dispatch(runSecurityOp({ op: "deleteSso", id: connection.id }))
            }
          >
            <Button
              type="button"
              size="sm"
              intent="ghost"
              className="btn-no-lift px-2"
              aria-label={t("security.sso.delete", { name: connection.name })}
              disabled={busy}
              data-testid={`sso-delete-${connection.id}`}
            >
              <Trash2 aria-hidden="true" className="h-4 w-4" />
            </Button>
          </ConfirmAction>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <ToggleRow
          key={`${connection.enforced}-${confirmEnforce}`}
          title={t("security.sso.enforce")}
          description={
            connection.active
              ? t("security.sso.enforceHint", { domain: connection.domain })
              : t("security.sso.enforceNeedsActive")
          }
          checked={connection.enforced}
          disabled={busy || !connection.active}
          onToggle={(on) =>
            on ? setConfirmEnforce(true) : update({ enforced: false })
          }
          data-testid={`sso-enforce-${connection.id}`}
        />
        <ToggleRow
          title={t("security.sso.fields.jit")}
          description={t("security.sso.fields.jitHint")}
          checked={connection.jitProvisioning}
          disabled={busy}
          onToggle={(jitProvisioning) => update({ jitProvisioning })}
          data-testid={`sso-jit-${connection.id}`}
          extra={
            <RoleSelect
              id={`sso-role-${connection.id}`}
              label={t("security.sso.fields.defaultRole")}
              value={connection.defaultRole}
              disabled={busy}
              onChange={(defaultRole) => update({ defaultRole })}
            />
          }
        />
      </div>

      {connection.serviceProvider && (
        <Disclosure
          label={t("security.sso.spTitle")}
          defaultOpen={!connection.active}
        >
          <Inset data-testid={`sso-sp-${connection.id}`}>
            <p className="text-ink-muted text-xs">{t("security.sso.spHint")}</p>
            <CopyValue
              label={t("security.sso.acsUrl")}
              value={connection.serviceProvider.acsUrl}
            />
            <CopyValue
              label={t("security.sso.entityId")}
              value={connection.serviceProvider.entityId}
            />
            <CopyValue
              label={t("security.sso.metadataUrl")}
              value={connection.serviceProvider.metadataUrl}
            />
          </Inset>
        </Disclosure>
      )}

      <ConfirmDialog
        isOpen={confirmEnforce}
        title={t("security.sso.enforceTitle", { domain: connection.domain })}
        confirmLabel={t("security.sso.enforceConfirm")}
        intent="invert"
        onClose={() => setConfirmEnforce(false)}
        onConfirm={() => {
          update({ enforced: true });
          setConfirmEnforce(false);
        }}
        data-testid={`sso-enforce-dialog-${connection.id}`}
      >
        <p>{t("security.sso.enforceBody", { domain: connection.domain })}</p>
        <p className="text-ink-muted text-xs">
          {t("security.sso.enforceBodyNote")}
        </p>
      </ConfirmDialog>
    </ListItem>
  );
}

export function SsoSection({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const connections = useAppSelector(selectSecurityCollection("sso"));
  const domains = useAppSelector(selectSecurityCollection("domains"));
  const [creating, setCreating] = useState(false);
  const verified = useMemo(
    () => domains.items.filter((domain) => domain.verified),
    [domains.items],
  );

  if (!canManage) {
    return (
      <SectionCard
        title={t("security.sso.title")}
        description={t("security.sso.description")}
        data-testid="security-sso"
      >
        <EmptyState
          variant="plain"
          size="sm"
          icon={<Lock className="h-5 w-5" />}
          title={t("security.sso.ownerOnly")}
          data-testid="sso-owner-only"
        />
      </SectionCard>
    );
  }

  return (
    <SectionCard
      title={t("security.sso.title")}
      description={t("security.sso.description")}
      data-testid="security-sso"
      action={
        <Button
          type="button"
          size="sm"
          intent="invert"
          className="btn-no-lift"
          icon={<Plus aria-hidden="true" className="h-4 w-4" />}
          disabled={verified.length === 0}
          onClick={() => setCreating(true)}
          data-testid="sso-new"
        >
          {t("security.sso.new")}
        </Button>
      }
    >
      {connections.status === "failed" ? (
        <EmptyState
          variant="plain"
          size="sm"
          title={t("security.loadFailed")}
          description={connections.error ?? undefined}
          action={{
            label: t("security.retry"),
            onClick: () => dispatch(fetchSecurity("sso")),
          }}
        />
      ) : connections.status !== "loaded" ? (
        <PageSpinner />
      ) : connections.items.length === 0 ? (
        verified.length === 0 ? (
          <EmptyState
            variant="plain"
            size="sm"
            icon={<Globe className="h-5 w-5" />}
            title={t("security.sso.needsDomain")}
            description={t("security.sso.needsDomainDescription")}
            data-testid="sso-needs-domain"
          />
        ) : (
          <EmptyState
            variant="plain"
            size="sm"
            icon={<KeyRound className="h-5 w-5" />}
            title={t("security.sso.empty")}
            description={t("security.sso.emptyDescription")}
            data-testid="sso-empty"
          />
        )
      ) : (
        <ListCard data-testid="sso-list">
          {connections.items.map((connection) => (
            <ConnectionRow key={connection.id} connection={connection} />
          ))}
        </ListCard>
      )}

      <SsoConnectionModal
        isOpen={creating}
        domains={verified}
        onClose={() => setCreating(false)}
      />
    </SectionCard>
  );
}
