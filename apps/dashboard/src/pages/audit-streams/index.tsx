import { Button, EmptyState, Tag } from "@4mica/ui";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import {
  selectActiveOrganization,
  selectCan,
} from "@stores/organization/selector";
import { PERMISSION } from "@stores/organization/type";
import {
  fetchSecurity,
  runSecurityOp,
  securityPendingKeys,
  selectIsSecurityPending,
  selectSecurityCollection,
} from "@stores/security";
import type {
  AuditStream,
  AuditStreamStatus,
  RevealedSecuritySecret,
} from "@stores/security/type";
import { formatDateTime } from "@utils/format";
import {
  FlaskConical,
  Pause,
  Play,
  Plus,
  Radio,
  RotateCw,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ListCard, ListItem } from "@/components/ListCard";
import { RetryState } from "@/components/LoadFailure";
import { SectionCard } from "@/components/layout";
import { PageSpinner } from "@/components/PageSpinner";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import {
  OneTimeSecret,
  ReadOnlyNotice,
  Unavailable,
} from "@/components/SecurityNotice";
import { SettingsPage } from "@/components/SettingsPage";
import { Spinner } from "@/components/Spinner";
import { useEphemeralSecret } from "@/hooks/useEphemeralSecret";
import { CreateStreamModal } from "./CreateStreamModal";
import { SIGNATURE_HEADER, verificationSnippet } from "./snippet";

const STATUS_VARIANT: Record<
  AuditStreamStatus,
  "success" | "neutral" | "error"
> = {
  ACTIVE: "success",
  PAUSED: "neutral",
  FAILING: "error",
};

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function StreamHint({ stream }: { stream: AuditStream }) {
  const { t } = useTranslation();
  if (stream.status === "FAILING") {
    return (
      <>
        <span data-testid={`stream-health-${stream.id}`}>
          {[
            stream.lastStatusCode ? `HTTP ${stream.lastStatusCode}` : null,
            t("security.streams.retrying", {
              date: formatDateTime(stream.nextAttemptAt),
            }),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {stream.lastError && (
          <>
            {" · "}
            <span
              className="text-danger"
              data-testid={`stream-error-${stream.id}`}
            >
              {stream.lastError}
            </span>
          </>
        )}
      </>
    );
  }
  return (
    <span data-testid={`stream-health-${stream.id}`}>
      {hostOf(stream.url)}
      {" · "}
      {stream.lastDeliveryAt
        ? t("security.streams.delivered", {
            date: formatDateTime(stream.lastDeliveryAt),
          })
        : t("security.streams.neverDelivered")}
    </span>
  );
}

function StreamRow({
  stream,
  canManage,
  onReveal,
}: {
  stream: AuditStream;
  canManage: boolean;
  onReveal: (secret: RevealedSecuritySecret) => void;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [confirm, setConfirm] = useState<"rotate" | "delete" | null>(null);
  const busy = useAppSelector((state) =>
    (
      [
        "updateStream",
        "rotateStream",
        "testStream",
        "resumeStream",
        "deleteStream",
      ] as const
    ).some((op) =>
      selectIsSecurityPending(securityPendingKeys.op(op, stream.id))(state),
    ),
  );
  const scope =
    stream.actionPrefixes.length > 0
      ? t("security.streams.prefixes", {
          prefixes: stream.actionPrefixes.join(", "),
        })
      : t("security.streams.allEvents");

  return (
    <>
      <ListItem
        data-testid={`stream-row-${stream.id}`}
        title={stream.name}
        tag={
          <>
            <Tag
              size="sm"
              variant={STATUS_VARIANT[stream.status]}
              data-testid={`stream-status-${stream.id}`}
            >
              {t(`security.streams.status.${stream.status}`)}
            </Tag>
            <span className="truncate text-ink-subtle text-xs" title={scope}>
              {scope}
            </span>
          </>
        }
        hint={<StreamHint stream={stream} />}
        actions={
          <>
            {busy && <Spinner size="sm" className="text-ink-subtle" />}
            {canManage && (
              <RowActionsMenu
                label={t("security.streams.actions", { name: stream.name })}
                disabled={busy}
                data-testid={`stream-actions-${stream.id}`}
              >
                <RowActionsMenu.Item
                  icon={FlaskConical}
                  onSelect={() =>
                    dispatch(runSecurityOp({ op: "testStream", id: stream.id }))
                  }
                  data-testid={`stream-test-${stream.id}`}
                >
                  {t("security.streams.test")}
                </RowActionsMenu.Item>
                {stream.status === "ACTIVE" ? (
                  <RowActionsMenu.Item
                    icon={Pause}
                    onSelect={() =>
                      dispatch(
                        runSecurityOp({
                          op: "updateStream",
                          id: stream.id,
                          data: { status: "PAUSED" },
                        }),
                      )
                    }
                    data-testid={`stream-pause-${stream.id}`}
                  >
                    {t("security.streams.pause")}
                  </RowActionsMenu.Item>
                ) : (
                  <RowActionsMenu.Item
                    icon={Play}
                    onSelect={() =>
                      dispatch(
                        runSecurityOp({ op: "resumeStream", id: stream.id }),
                      )
                    }
                    data-testid={`stream-resume-${stream.id}`}
                  >
                    {t("security.streams.resume")}
                  </RowActionsMenu.Item>
                )}
                <RowActionsMenu.Item
                  icon={RotateCw}
                  onSelect={() => setConfirm("rotate")}
                  data-testid={`stream-rotate-${stream.id}`}
                >
                  {t("security.streams.rotate")}
                </RowActionsMenu.Item>
                <RowActionsMenu.Item
                  icon={Trash2}
                  tone="danger"
                  onSelect={() => setConfirm("delete")}
                  data-testid={`stream-delete-${stream.id}`}
                >
                  {t("security.streams.delete")}
                </RowActionsMenu.Item>
              </RowActionsMenu>
            )}
          </>
        }
      />

      <ConfirmDialog
        isOpen={confirm !== null}
        title={
          confirm === "rotate"
            ? t("security.streams.rotateTitle", { name: stream.name })
            : t("security.streams.deleteTitle", { name: stream.name })
        }
        confirmLabel={
          confirm === "rotate"
            ? t("security.streams.rotate")
            : t("security.streams.delete")
        }
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          dispatch(
            confirm === "rotate"
              ? runSecurityOp({ op: "rotateStream", id: stream.id }, onReveal)
              : runSecurityOp({ op: "deleteStream", id: stream.id }),
          );
          setConfirm(null);
        }}
        data-testid={`stream-confirm-${stream.id}`}
      >
        <p>
          {confirm === "rotate"
            ? t("security.streams.rotateBody")
            : t("security.streams.deleteBody")}
        </p>
      </ConfirmDialog>
    </>
  );
}

function Streams() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const canManage = useAppSelector(selectCan(PERMISSION.SECURITY_MANAGE));
  const streams = useAppSelector(selectSecurityCollection("streams"));
  const [creating, setCreating] = useState(false);
  const { secret, reveal, clear } =
    useEphemeralSecret<RevealedSecuritySecret>();

  useEffect(() => {
    dispatch(fetchSecurity("streams"));
  }, [dispatch]);

  return (
    <>
      {!canManage && (
        <ReadOnlyNotice
          message={t("security.streams.readOnly")}
          testId="streams-read-only"
        />
      )}

      {secret?.kind === "streamSecret" && (
        <OneTimeSecret
          title={t("security.streams.secretTitle", { name: secret.name })}
          values={[
            { label: t("security.streams.secret"), value: secret.secret },
            {
              label: t("security.streams.snippet", {
                header: SIGNATURE_HEADER,
              }),
              value: verificationSnippet(),
              block: true,
            },
          ]}
          onDismiss={clear}
          data-testid="stream-secret"
        />
      )}

      <SectionCard
        title={t("security.streams.title")}
        description={t("security.streams.description")}
        action={
          canManage && (
            <Button
              type="button"
              intent="invert"
              size="sm"
              className="btn-no-lift"
              icon={<Plus aria-hidden="true" className="h-4 w-4" />}
              onClick={() => setCreating(true)}
              data-testid="stream-create"
            >
              {t("security.streams.createTitle")}
            </Button>
          )
        }
      >
        {streams.status === "failed" ? (
          <RetryState
            message={streams.error ?? t("security.loadFailed")}
            onRetry={() => dispatch(fetchSecurity("streams"))}
          />
        ) : streams.status !== "loaded" ? (
          <PageSpinner />
        ) : streams.items.length === 0 ? (
          <EmptyState
            variant="plain"
            size="sm"
            icon={<Radio className="h-5 w-5" />}
            title={t("security.streams.empty")}
            description={t("security.streams.emptyDescription")}
            data-testid="streams-empty"
          />
        ) : (
          <ListCard data-testid="streams-list">
            {streams.items.map((stream) => (
              <StreamRow
                key={stream.id}
                stream={stream}
                canManage={canManage}
                onReveal={reveal}
              />
            ))}
          </ListCard>
        )}
      </SectionCard>

      {canManage && (
        <CreateStreamModal
          isOpen={creating}
          onClose={() => setCreating(false)}
          onReveal={reveal}
        />
      )}
    </>
  );
}

export function AuditStreamsSettings() {
  const organization = useAppSelector(selectActiveOrganization);
  const canRead = useAppSelector(selectCan(PERMISSION.AUDIT_READ));

  return (
    <SettingsPage
      titleKey="page.settings.auditStreams.title"
      descriptionKey="page.settings.auditStreams.description"
    >
      {!canRead || organization?.personal ? (
        <Unavailable
          personal={Boolean(organization?.personal)}
          testId="streams-unavailable"
        />
      ) : (
        <Streams />
      )}
    </SettingsPage>
  );
}
