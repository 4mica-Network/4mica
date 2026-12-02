import { Button, EmptyState, Tag } from "@4mica/ui";
import {
  deleteApiKey,
  developerPendingKeys,
  renameApiKey,
  revokeApiKey,
  rotateApiKey,
  selectApiKeys,
  selectIsDeveloperPending,
} from "@stores/developer";
import type { ApiKey, RevealSecret } from "@stores/developer/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { selectCan } from "@stores/organization/selector";
import { PERMISSION } from "@stores/organization/type";
import { formatDate } from "@utils/format";
import { Ban, KeyRound, Plus, RotateCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { FieldRow, Select } from "@/components/form";
import { IpAllowlistEditor } from "@/components/IpAllowlistField/IpAllowlistEditor";
import { ListCard, ListItem } from "@/components/ListCard";
import { SectionCard } from "@/components/layout";
import { WriteRestricted } from "@/components/Organization/WriteRestricted";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { CreateApiKeyModal } from "./CreateApiKeyModal";

type Confirming = "rotate" | "revoke" | "delete" | null;

export const GRACE_HOURS = [0, 1, 24, 72, 168] as const;

function ApiKeyRow({
  apiKey,
  onReveal,
}: {
  apiKey: ApiKey;
  onReveal: RevealSecret;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isPending = useAppSelector(
    selectIsDeveloperPending(developerPendingKeys.apiKey(apiKey.id)),
  );
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [grace, setGrace] = useState("24");
  const isRevoked = Boolean(apiKey.revokedAt);

  return (
    <>
      <ListItem
        data-testid={`api-key-${apiKey.id}`}
        title={apiKey.name}
        tag={
          isRevoked && (
            <Tag size="sm" variant="error">
              {t("developer.keys.revoked")}
            </Tag>
          )
        }
        hint={
          <>
            <code className="font-mono">
              {apiKey.prefix}…{apiKey.last4}
            </code>
            {" · "}
            {apiKey.lastUsedAt
              ? t("developer.lastUsedOn", {
                  date: formatDate(apiKey.lastUsedAt),
                })
              : t("developer.neverUsed")}
            {apiKey.expiresAt &&
              !isRevoked &&
              ` · ${t("developer.keys.expires", { date: formatDate(apiKey.expiresAt) })}`}
          </>
        }
        actions={
          <>
            {!isRevoked && (
              <IpAllowlistEditor
                id={`api-key-ip-${apiKey.id}`}
                keyName={apiKey.name}
                value={apiKey.ipAllowlist}
                disabled={isPending}
                onSave={(ipAllowlist) =>
                  dispatch(renameApiKey({ id: apiKey.id, ipAllowlist }))
                }
              />
            )}
            <RowActionsMenu
              label={t("developer.actionsFor", { name: apiKey.name })}
              disabled={isPending}
              width="w-44"
              data-testid={`api-key-menu-${apiKey.id}`}
            >
              {!isRevoked && (
                <RowActionsMenu.Item
                  icon={RotateCw}
                  onSelect={() => setConfirming("rotate")}
                  data-testid={`api-key-rotate-${apiKey.id}`}
                >
                  {t("developer.keys.rotate")}
                </RowActionsMenu.Item>
              )}
              {!isRevoked && (
                <RowActionsMenu.Item
                  icon={Ban}
                  onSelect={() => setConfirming("revoke")}
                >
                  {t("developer.keys.revoke")}
                </RowActionsMenu.Item>
              )}
              <RowActionsMenu.Item
                icon={Trash2}
                tone="danger"
                onSelect={() => setConfirming("delete")}
              >
                {t("developer.keys.delete")}
              </RowActionsMenu.Item>
            </RowActionsMenu>
          </>
        }
      />

      <ConfirmDialog
        isOpen={confirming === "rotate"}
        title={t("developer.keys.rotateConfirm", { name: apiKey.name })}
        confirmLabel={t("developer.keys.rotate")}
        isPending={isPending}
        onConfirm={() => {
          dispatch(
            rotateApiKey(
              { id: apiKey.id, expireOldInHours: Number(grace) },
              onReveal,
            ),
          );
          setConfirming(null);
        }}
        onClose={() => setConfirming(null)}
        data-testid={`api-key-rotate-confirm-${apiKey.id}`}
      >
        <p>{t("developer.keys.rotateConsequence")}</p>
        <FieldRow
          title={t("developer.keys.grace")}
          htmlFor={`api-key-grace-${apiKey.id}`}
        >
          <Select
            id={`api-key-grace-${apiKey.id}`}
            value={grace}
            options={GRACE_HOURS.map((hours) => ({
              value: String(hours),
              title:
                hours === 0
                  ? t("developer.keys.graceNone")
                  : t("developer.keys.graceHours", { count: hours }),
            }))}
            onChange={setGrace}
          />
        </FieldRow>
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={confirming === "revoke"}
        title={t("developer.keys.revokeConfirm", { name: apiKey.name })}
        confirmLabel={t("developer.keys.revoke")}
        isPending={isPending}
        onConfirm={() => {
          dispatch(revokeApiKey({ id: apiKey.id }));
          setConfirming(null);
        }}
        onClose={() => setConfirming(null)}
      >
        <p>{t("developer.keys.revokeConsequence")}</p>
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={confirming === "delete"}
        title={t("developer.keys.deleteConfirm", { name: apiKey.name })}
        confirmLabel={t("confirm.delete")}
        isPending={isPending}
        onConfirm={() => {
          dispatch(deleteApiKey({ id: apiKey.id }));
          setConfirming(null);
        }}
        onClose={() => setConfirming(null)}
      >
        <p>{t("confirm.irreversible")}</p>
      </ConfirmDialog>
    </>
  );
}

export function ApiKeysCard({ onReveal }: { onReveal: RevealSecret }) {
  const { t } = useTranslation();
  const apiKeys = useAppSelector(selectApiKeys);
  const canManage = useAppSelector(selectCan(PERMISSION.RESOURCES_WRITE));
  const [creating, setCreating] = useState(false);

  return (
    <SectionCard
      title={t("developer.keys.title")}
      description={t("developer.keys.description")}
      action={
        canManage && (
          <Button
            type="button"
            intent="invert"
            size="sm"
            className="btn-no-lift"
            icon={<Plus aria-hidden="true" className="h-4 w-4" />}
            onClick={() => setCreating(true)}
            data-testid="api-key-create"
          >
            {t("developer.keys.create")}
          </Button>
        )
      }
    >
      <WriteRestricted>
        {apiKeys.length === 0 ? (
          <EmptyState
            variant="plain"
            size="sm"
            icon={<KeyRound className="h-5 w-5" />}
            title={t("developer.keys.emptyTitle")}
            description={t("developer.keys.emptyDescription")}
            data-testid="api-keys"
          />
        ) : (
          <ListCard data-testid="api-keys-list">
            {apiKeys.map((apiKey) => (
              <ApiKeyRow key={apiKey.id} apiKey={apiKey} onReveal={onReveal} />
            ))}
          </ListCard>
        )}
      </WriteRestricted>

      <CreateApiKeyModal
        isOpen={creating}
        onClose={() => setCreating(false)}
        onReveal={onReveal}
      />
    </SectionCard>
  );
}
