import { Asterisk } from "lucide-react";
import { createContext, type ReactNode, use, useId } from "react";

export interface FieldA11y {
  id?: string;
  labelId?: string;
  describedBy?: string;
  required?: boolean;
}

const FieldContext = createContext<FieldA11y>({});

export const useFieldA11y = (): FieldA11y => use(FieldContext);

const joinIds = (...ids: (string | undefined)[]): string | undefined =>
  ids.filter(Boolean).join(" ") || undefined;

function FieldLabel({
  id,
  htmlFor,
  required,
  children,
}: {
  id: string;
  htmlFor: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <label
      id={id}
      htmlFor={htmlFor}
      className="inline-flex items-center gap-1 font-medium text-ink-strong text-sm"
    >
      {children}
      {required && (
        <Asterisk aria-hidden="true" className="h-2 w-2 text-danger" />
      )}
    </label>
  );
}

function Hint({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="mt-0.5 text-ink-muted text-xs">
      {children}
    </p>
  );
}

const useFieldIds = (htmlFor: string | undefined) => {
  const generated = useId();
  const id = htmlFor ?? `field-${generated}`;
  return {
    id,
    labelId: `${id}-label`,
    hintId: `${id}-hint`,
    errorId: `${id}-row-error`,
  };
};

export function FieldRow({
  title,
  description,
  htmlFor,
  required,
  action,
  children,
}: {
  title: string;
  description?: string;
  htmlFor?: string;
  required?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  const { id, labelId, hintId } = useFieldIds(htmlFor);
  const field: FieldA11y = {
    id,
    labelId,
    required,
    describedBy: description ? hintId : undefined,
  };

  return (
    <div className="flex flex-col py-3 first:pt-0 last:pb-0">
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <FieldLabel id={labelId} htmlFor={id} required={required}>
            {title}
          </FieldLabel>
          {description && <Hint id={hintId}>{description}</Hint>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className="mt-2">
        <FieldContext value={field}>{children}</FieldContext>
      </div>
    </div>
  );
}

export function SettingRow({
  title,
  description,
  htmlFor,
  required,
  error,
  children,
}: {
  title: string;
  description?: string;
  htmlFor?: string;
  required?: boolean;
  error?: string;
  children: ReactNode;
}) {
  const { id, labelId, hintId, errorId } = useFieldIds(htmlFor);
  const field: FieldA11y = {
    id,
    labelId,
    required,
    describedBy: joinIds(
      description ? hintId : undefined,
      error ? errorId : undefined,
    ),
  };

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 sm:pr-6">
        <FieldLabel id={labelId} htmlFor={id} required={required}>
          {title}
        </FieldLabel>
        {description && <Hint id={hintId}>{description}</Hint>}
        {error && (
          <p
            id={errorId}
            aria-live="polite"
            className="mt-1 text-danger text-xs"
          >
            {error}
          </p>
        )}
      </div>
      <div className="w-full shrink-0 sm:w-64">
        <FieldContext value={field}>{children}</FieldContext>
      </div>
    </div>
  );
}

export function InlineFieldRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="font-medium text-ink-strong text-sm">{title}</p>
        {description && (
          <p className="mt-0.5 text-ink-muted text-xs">{description}</p>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
