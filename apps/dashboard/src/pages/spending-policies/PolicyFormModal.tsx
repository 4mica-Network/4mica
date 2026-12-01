import { Button, Modal } from "@4mica/ui";
import {
  clearFinanceIssues,
  financePendingKeys,
  savePolicy,
  selectFinanceError,
  selectFinanceIssues,
  selectIsFinancePending,
} from "@stores/finance";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { selectActiveProjectId } from "@stores/project/selector";
import { BellRing } from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { StepIndicator } from "@/components/Onboarding/StepIndicator";
import { useOnSuccess } from "@/hooks/useOnSuccess";
import { firstStepWith, useStepWithIssue } from "@/hooks/useStepWithIssue";
import {
  emptyDraft,
  type PolicyDraft,
  type PolicyErrorKey,
  toPolicyInput,
  validatePolicy,
} from "./form";
import { usePolicyFields, useTokenChoices } from "./usePolicyFields";

const STEPS = ["basics", "target", "limits"] as const;

const STEP_FIELDS: readonly (readonly PolicyErrorKey[])[] = [
  ["name", "mode"],
  ["scope", "projectId", "agentId", "apiKeyId"],
  [
    "token",
    "limits",
    "perPaymentLimit",
    "dailyLimit",
    "monthlyLimit",
    "approvalThreshold",
    "approvalsRequired",
    "allowedRecipients",
    "alertThresholds",
  ],
];

const stepOf = (key: PolicyErrorKey): number =>
  firstStepWith(STEP_FIELDS, [key]);

export function PolicyFormModal({
  isOpen,
  simple = false,
  onClose,
}: {
  isOpen: boolean;
  simple?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const formId = useId();
  const activeProjectId = useAppSelector(selectActiveProjectId);
  const isSaving = useAppSelector(
    selectIsFinancePending(financePendingKeys.savePolicy),
  );
  const failed = Boolean(useAppSelector(selectFinanceError));
  const issues = useAppSelector(selectFinanceIssues);
  const defaultToken = useTokenChoices(null)[0]?.value ?? "";

  const [draft, setDraft] = useState<PolicyDraft>(() =>
    emptyDraft(activeProjectId ?? ""),
  );
  const [step, setStep] = useState(0);
  const [checkedStep, setCheckedStep] = useState(-1);
  useStepWithIssue(issues, STEP_FIELDS, setStep);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setDraft({
      ...emptyDraft(activeProjectId ?? ""),
      token: defaultToken,
    });
    setStep(0);
    setCheckedStep(-1);
    dispatch(clearFinanceIssues());
  }, [dispatch, isOpen, activeProjectId, defaultToken]);

  useOnSuccess(isSaving, failed, onClose);

  const errors = validatePolicy(draft, t);
  const shown = (key: PolicyErrorKey) =>
    (stepOf(key) <= checkedStep ? errors[key] : undefined) ?? issues[key];

  const fields = usePolicyFields({
    draft,
    setDraft,
    shown,
    simple,
    policy: null,
  });

  const isLastStep = step === STEPS.length - 1;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setCheckedStep((current) => Math.max(current, step));
    const invalid = Object.keys(errors) as PolicyErrorKey[];
    if (!isLastStep) {
      if (invalid.some((key) => stepOf(key) === step)) {
        return;
      }
      setStep((current) => current + 1);
      return;
    }
    if (invalid.length > 0 || isSaving) {
      const firstBadStep = firstStepWith(STEP_FIELDS, invalid);
      if (firstBadStep >= 0) {
        setCheckedStep(STEPS.length - 1);
        setStep(firstBadStep);
      }
      return;
    }
    dispatch(savePolicy({ data: toPolicyInput(draft) }));
  };

  const stepContent: ReactNode[] = [
    <>
      {fields.name}
      {fields.mode}
    </>,
    fields.target,
    <>
      {fields.limits}
      <p
        className="mt-2 flex items-start gap-2 text-ink-muted text-xs"
        data-testid="policy-alerts-note"
      >
        <BellRing aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        {t("finance.policy.alertsNote")}
      </p>
    </>,
  ];

  return (
    <Modal
      closeLabel={t("modal.close")}
      isOpen={isOpen}
      onClose={onClose}
      title={t("finance.policy.createTitle")}
      size="lg"
      data-testid="policy-form-modal"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          {step > 0 ? (
            <Button
              intent="ghost"
              size="sm"
              onClick={() => setStep((current) => current - 1)}
              disabled={isSaving}
              data-testid="policy-form-back"
            >
              {t("finance.policy.back")}
            </Button>
          ) : (
            <Button
              intent="ghost"
              size="sm"
              onClick={onClose}
              disabled={isSaving}
            >
              {t("confirm.cancel")}
            </Button>
          )}
          <Button
            type="submit"
            form={formId}
            intent="invert"
            size="sm"
            className="btn-no-lift min-w-24 text-sm"
            loading={isLastStep && isSaving}
            data-testid={
              isLastStep ? "policy-form-submit" : "policy-form-continue"
            }
          >
            {isLastStep
              ? t("finance.policy.create")
              : t("finance.policy.continue")}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        onSubmit={submit}
        noValidate
        className="flex flex-col gap-4"
      >
        <StepIndicator current={step} total={STEPS.length} />
        {STEPS[step] !== "target" && (
          <div>
            <h3 className="font-medium text-ink-strong text-sm">
              {t(`finance.policy.steps.${STEPS[step]}.title`)}
            </h3>
            <p className="mt-0.5 text-ink-muted text-xs">
              {t(`finance.policy.steps.${STEPS[step]}.lead`)}
            </p>
          </div>
        )}
        <div>{stepContent[step]}</div>
      </form>
    </Modal>
  );
}
