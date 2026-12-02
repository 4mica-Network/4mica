import { Button, EmptyState, Tag } from "@4mica/ui";
import {
  deleteApiKey,
  developerPendingKeys,
  renameApiKey,
  revokeApiKey,
  selectApiKeys,
  selectIsDeveloperPending,
} from "@stores/developer";
import type { ApiKey, RevealSecret } from "@stores/developer/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { selectProjectCan } from "@stores/project/selector";
import { PROJECT_PERMISSION } from "@stores/project/type";
import { formatDate } from "@utils/format";
import { Ban, KeyRound, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { IpAllowlistEditor } from "@/components/IpAllowlistField/IpAllowlistEditor";
import { ListCard, ListItem } from "@/components/ListCard";
import { SectionCard } from "@/components/layout";
import { ProjectRestricted } from "@/components/Project/ProjectRestricted";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { CreateApiKeyModal } from "./CreateApiKeyModal";

type Confirming = "revoke" | "delete" | null;

function ApiKeyRow({ apiKey }: { apiKey: ApiKey }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isPending = useAppSelector(
    selectIsDeveloperPending(developerPendingKeys.apiKey(apiKey.id)),
  );
  const [confirming, setConfirming] = useState<Confirming>(null);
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
  const canManage = useAppSelector(
    selectProjectCan(PROJECT_PERMISSION.KEYS_MANAGE),
  );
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
      <ProjectRestricted permission={PROJECT_PERMISSION.KEYS_MANAGE}>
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
              <ApiKeyRow key={apiKey.id} apiKey={apiKey} />
            ))}
          </ListCard>
        )}
      </ProjectRestricted>

      <CreateApiKeyModal
        isOpen={creating}
        onClose={() => setCreating(false)}
        onReveal={onReveal}
      />
    </SectionCard>
  );
}
