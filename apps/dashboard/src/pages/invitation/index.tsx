import { Avatar, Button } from "@4mica/ui";
import { useClerk } from "@clerk/clerk-react";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import {
  acceptInvitation,
  declineInvitation,
  fetchInvitation,
  organizationPendingKeys,
} from "@stores/organization/actions";
import {
  selectInvitation,
  selectIsOrganizationPending,
} from "@stores/organization/selector";
import { formatDate } from "@utils/format";
import { m } from "framer-motion";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { PageSpinner } from "@/components/PageSpinner";
import { usePageTitle } from "@/hooks/usePageTitle";

const FAILURES: Record<string, string> = {
  invitation_unavailable: "invitation.unavailable",
  invitation_email_mismatch: "invitation.mismatch",
  not_found: "invitation.notFound",
};

const ACTION = "h-12 text-sm";

function Frame({ children }: { children: ReactNode }) {
  return (
    <m.main
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.3, ease: "easeOut" }}
      className="flex min-h-dvh w-full flex-col items-center justify-center overflow-y-auto bg-surface-deep p-10"
    >
      <div className="flex w-91.25 max-w-full flex-col items-center text-center">
        {children}
      </div>
    </m.main>
  );
}

function Heading({
  title,
  body,
  testId,
}: {
  title: string;
  body: ReactNode;
  testId: string;
}) {
  return (
    <div data-testid={testId}>
      <h1 className="font-semibold text-3xl text-ink-strong tracking-tight">
        {title}
      </h1>
      <p className="mt-4 text-ink-muted text-sm">{body}</p>
    </div>
  );
}

function HomeButton({ primary = false }: { primary?: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <Button
      type="button"
      intent={primary ? "invert" : "ghost"}
      block
      className={`btn-no-lift ${ACTION}`}
      onClick={() => navigate("/", { replace: true })}
    >
      {t("invitation.home")}
    </Button>
  );
}

function Message({
  title,
  body,
  testId,
  action,
}: {
  title: string;
  body: string;
  testId: string;
  action?: ReactNode;
}) {
  return (
    <Frame>
      <Heading title={title} body={body} testId={testId} />
      <div className="mt-10 flex w-full flex-col gap-2">
        {action}
        <HomeButton primary={!action} />
      </div>
    </Frame>
  );
}

function SwitchAccount({ token }: { token: string }) {
  const { t } = useTranslation();
  const { signOut } = useClerk();
  const [leaving, setLeaving] = useState(false);
  return (
    <Button
      type="button"
      intent="invert"
      block
      className={`btn-no-lift ${ACTION}`}
      loading={leaving}
      onClick={() => {
        setLeaving(true);
        void signOut({
          redirectUrl: `/invitations/${encodeURIComponent(token)}`,
        });
      }}
      data-testid="invitation-switch-account"
    >
      {t("invitation.mismatch.switchAccount")}
    </Button>
  );
}

export function InvitationPage() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const { token = "" } = useParams();
  const invitation = useAppSelector(selectInvitation);
  const accepting = useAppSelector(
    selectIsOrganizationPending(organizationPendingKeys.accept),
  );
  const declining = useAppSelector(
    selectIsOrganizationPending(organizationPendingKeys.decline),
  );
  usePageTitle(t("invitation.title"));

  const current = invitation.token === token;

  useEffect(() => {
    if (token && !current) {
      dispatch(fetchInvitation(token));
    }
  }, [current, dispatch, token]);

  if (
    !current ||
    invitation.status === "loading" ||
    invitation.status === "idle"
  ) {
    return <PageSpinner />;
  }

  if (invitation.status === "accepted") {
    return <Navigate to="/" replace />;
  }

  if (invitation.status === "declined") {
    return (
      <Message
        title={t("invitation.declined.title")}
        body={t("invitation.declined.body")}
        testId="invitation-declined"
      />
    );
  }

  if (invitation.status === "failed") {
    const failure = FAILURES[invitation.errorCode ?? ""];
    if (invitation.errorCode === "invitation_email_mismatch") {
      return (
        <Message
          title={t("invitation.mismatch.title")}
          body={
            invitation.preview
              ? t("invitation.mismatch.sentTo", {
                  email: invitation.preview.email,
                })
              : t("invitation.mismatch.body")
          }
          testId="invitation-invitation_email_mismatch"
          action={<SwitchAccount token={token} />}
        />
      );
    }
    return failure ? (
      <Message
        title={t(`${failure}.title`)}
        body={t(`${failure}.body`)}
        testId={`invitation-${invitation.errorCode}`}
      />
    ) : (
      <Message
        title={t("invitation.error.title")}
        body={invitation.error ?? ""}
        testId="invitation-error"
      />
    );
  }

  const preview = invitation.preview;
  if (!preview) {
    return <PageSpinner />;
  }

  const values = {
    organization: preview.organization.name,
    role: t(`organization.role.${preview.role}`),
    inviter: preview.invitedBy?.name ?? "",
  };

  return (
    <Frame>
      <Avatar
        src={preview.organization.avatarUrl}
        name={preview.organization.name}
        alt=""
        size="md"
        className="mb-6 border-0 bg-overlay/15 text-ink-strong"
      />
      <Heading
        title={t("invitation.title")}
        testId="invitation-preview"
        body={
          <>
            {preview.invitedBy
              ? t("invitation.body", values)
              : t("invitation.bodyNoInviter", values)}
            <span className="mt-1 block text-ink-subtle text-xs">
              {t("invitation.details", {
                email: preview.email,
                date: formatDate(preview.expiresAt),
              })}
            </span>
          </>
        }
      />
      <div className="mt-10 flex w-full flex-col gap-2">
        <Button
          type="button"
          intent="invert"
          block
          className={`btn-no-lift ${ACTION}`}
          loading={accepting}
          disabled={declining}
          onClick={() => dispatch(acceptInvitation(token))}
          data-testid="invitation-accept"
        >
          {t("invitation.accept")}
        </Button>
        <Button
          type="button"
          intent="ghost"
          block
          className={`btn-no-lift ${ACTION}`}
          loading={declining}
          disabled={accepting}
          onClick={() => dispatch(declineInvitation(token))}
          data-testid="invitation-decline"
        >
          {t("invitation.decline")}
        </Button>
      </div>
    </Frame>
  );
}
