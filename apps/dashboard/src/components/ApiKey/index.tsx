import { Tag } from "@4mica/ui";
import {
  API_KEY_SCOPES,
  type ApiKey,
  type ApiKeyScope,
} from "@stores/developer/type";
import { useTranslation } from "react-i18next";
import { ComboBox, FieldRow } from "@/components/form";

export function ApiKeyTags({ apiKey }: { apiKey: ApiKey }) {
  const { t } = useTranslation();
  const production = apiKey.environment === "PRODUCTION";
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      <Tag
        size="sm"
        variant={production ? "warning" : "neutral"}
        data-testid={`api-key-environment-${apiKey.id}`}
      >
        {t(production ? "environment.production" : "environment.sandbox")}
      </Tag>
      {(apiKey.ipAllowlist?.length ?? 0) > 0 && (
        <Tag
          size="sm"
          variant="default"
          data-testid={`api-key-ip-${apiKey.id}`}
        >
          {t("ipAllowlist.restricted", {
            count: apiKey.ipAllowlist?.length ?? 0,
          })}
        </Tag>
      )}
      {(apiKey.scopes ?? []).map((scope) => (
        <Tag key={scope} size="sm" variant="neutral">
          {t(`apiKey.scope.${scope}`)}
        </Tag>
      ))}
    </div>
  );
}

export function ScopePicker({
  idPrefix,
  value,
  onChange,
  error,
}: {
  idPrefix: string;
  value: ApiKeyScope[];
  onChange: (scopes: ApiKeyScope[]) => void;
  error?: string;
}) {
  const { t } = useTranslation();
  const titles = API_KEY_SCOPES.filter((scope) => value.includes(scope)).map(
    (scope) => t(`apiKey.scope.${scope}`),
  );

  return (
    <FieldRow title={t("apiKey.scopes")} htmlFor={idPrefix} required>
      <ComboBox
        id={idPrefix}
        searchable={false}
        options={API_KEY_SCOPES.map((scope) => ({
          value: scope,
          title: t(`apiKey.scope.${scope}`),
        }))}
        selectedValues={value}
        selectedText={() => titles.join(", ")}
        onChange={(selected) =>
          onChange(API_KEY_SCOPES.filter((scope) => selected.includes(scope)))
        }
        data-testid={idPrefix}
      />
      {error && (
        <p className="mt-2 text-danger text-xs" role="alert">
          {error}
        </p>
      )}
    </FieldRow>
  );
}
