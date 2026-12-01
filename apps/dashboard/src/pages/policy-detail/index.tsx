import {
  clearFinanceIssues,
  fetchPolicy,
  selectPolicyDetail,
  selectPolicyError,
  selectPolicyStatus,
} from "@stores/finance";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { selectCan } from "@stores/organization/selector";
import { PERMISSION } from "@stores/organization/type";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import { BackBar } from "@/components/BackBar";
import { LoadFailure } from "@/components/LoadFailure";
import { PageSpinner } from "@/components/PageSpinner";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useWorkspaceMode } from "@/hooks/useWorkspaceMode";
import { PolicyControls } from "./PolicyControls";
import { PolicySettings } from "./PolicySettings";
import { UsageCards } from "./UsageCards";

const LIST_PATH = "/finance/policies";

export function PolicyDetail() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { id = "" } = useParams<{ id: string }>();
  const { personal } = useWorkspaceMode();
  const shown = useAppSelector(selectPolicyDetail);
  const status = useAppSelector(selectPolicyStatus);
  const error = useAppSelector(selectPolicyError);
  const canManage = useAppSelector(selectCan(PERMISSION.FINANCE_MANAGE));
  const policy = shown?.id === id ? shown : null;
  const seen = useRef(false);

  const listTitle = t(
    personal ? "finance.limits.title" : "finance.policies.title",
  );
  usePageTitle(policy ? `${policy.name} · ${listTitle}` : listTitle);

  useEffect(() => {
    dispatch(fetchPolicy(id));
    dispatch(clearFinanceIssues());
  }, [dispatch, id]);

  useEffect(() => {
    if (policy) {
      seen.current = true;
    } else if (seen.current) {
      navigate(LIST_PATH, { replace: true });
    }
  }, [policy, navigate]);

  if (!policy && status !== "failed") {
    return <PageSpinner />;
  }

  if (!policy) {
    return (
      <LoadFailure
        notFound={!error}
        notFoundLabel={t("finance.policy.detail.notFound")}
        message={error}
        onRetry={() => dispatch(fetchPolicy(id))}
        backTo={LIST_PATH}
        backLabel={listTitle}
      />
    );
  }

  return (
    <div className="flex w-full animate-fade-in flex-col pb-16">
      <BackBar label={listTitle} to={LIST_PATH} />

      <div className="mx-auto flex w-full flex-col gap-6 lg:max-w-3xl">
        <h1 className="font-semibold text-ink-strong text-lg tracking-tight">
          {policy.name}
        </h1>
        <UsageCards policy={policy} />
        {canManage && (
          <>
            <PolicySettings policy={policy} simple={personal} />
            <PolicyControls policy={policy} />
          </>
        )}
      </div>
    </div>
  );
}
