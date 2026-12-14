import { Button, EmptyState, Tag } from "@4mica/ui";
import {
  developerPendingKeys,
  fetchCliSessions,
  revokeCliSession,
  selectCliSessions,
  selectCliSessionsError,
  selectCliSessionsLoading,
  selectHasLoadedCliSessions,
  selectIsDeveloperPending,
} from "@stores/developer";
import type { CliSession, RevealSecret } from "@stores/developer/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { formatDate } from "@utils/format";
import { Plus, Terminal } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ListCard, ListItem } from "@/components/ListCard";
import { RetryState } from "@/components/LoadFailure";
import { SectionCard } from "@/components/layout";
import { PageSpinner } from "@/components/PageSpinner";
import { CreateCliTokenModal } from "./CreateCliTokenModal";

function CliSessionRow({ session }: { session: CliSession }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isPending = useAppSelector(
    selectIsDeveloperPending(developerPendingKeys.cliSession(session.id)),
  );
  const [confirming, setConfirming] = useState(false);
  const organization = session.organization
    ? session.organization.name ||
      session.organization.handle ||
      session.organization.id
    : t("developer.cli.anyOrganization");

  return (
    <>
      <ListItem
        data-testid="cli-session"
        title={session.name}
        tag={
          <Tag size="sm" variant="neutral">
            {session.kind === "DEVICE"
              ? t("developer.cli.kindDevice")
              : t("developer.cli.kindToken")}
          </Tag>
        }
        hint={
          <>
            <span data-testid="cli-session-organization">{organization}</span>
            {" · "}
            {t("developer.cli.expiresOn", {
              date: formatDate(session.expiresAt),
            })}
          </>
        }
        actions={
          <Button
            type="button"
            size="sm"
            intent="ghost"
            className="btn-no-lift"
            disabled={isPending}
            onClick={() => setConfirming(true)}
            data-testid={`cli-session-revoke-${session.id}`}
          >
            {t("developer.cli.revoke")}
          </Button>
        }
      />

      <ConfirmDialog
        isOpen={confirming}
        title={t("developer.cli.revokeConfirm", { name: session.name })}
        confirmLabel={t("developer.cli.revoke")}
        isPending={isPending}
        onConfirm={() => {
          dispatch(revokeCliSession({ id: session.id }));
          setConfirming(false);
        }}
        onClose={() => setConfirming(false)}
      >
        <p>{t("developer.cli.revokeConsequence")}</p>
      </ConfirmDialog>
    </>
  );
}

export function CliSessionsCard({ onReveal }: { onReveal: RevealSecret }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const sessions = useAppSelector(selectCliSessions);
  const isLoading = useAppSelector(selectCliSessionsLoading);
  const hasLoaded = useAppSelector(selectHasLoadedCliSessions);
  const loadError = useAppSelector(selectCliSessionsError);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    dispatch(fetchCliSessions());
  }, [dispatch]);

  return (
    <SectionCard
      id="cli"
      title={t("developer.cli.title")}
      description={t("developer.cli.description")}
      action={
        <Button
          type="button"
          intent="invert"
          size="sm"
          className="btn-no-lift"
          icon={<Plus aria-hidden="true" className="h-4 w-4" />}
          onClick={() => setCreating(true)}
          data-testid="cli-token-create"
        >
          {t("developer.cli.create")}
        </Button>
      }
    >
      {isLoading && !hasLoaded ? (
        <PageSpinner />
      ) : !hasLoaded && loadError ? (
        <RetryState
          message={loadError}
          onRetry={() => dispatch(fetchCliSessions())}
        />
      ) : sessions.length === 0 ? (
        <EmptyState
          variant="plain"
          size="sm"
          icon={<Terminal className="h-5 w-5" />}
          title={t("developer.cli.emptyTitle")}
          description={t("developer.cli.emptyDescription")}
          data-testid="cli-sessions"
        />
      ) : (
        <ListCard data-testid="cli-sessions-list">
          {sessions.map((session) => (
            <CliSessionRow key={session.id} session={session} />
          ))}
        </ListCard>
      )}

      <CreateCliTokenModal
        isOpen={creating}
        onClose={() => setCreating(false)}
        onReveal={onReveal}
      />
    </SectionCard>
  );
}
