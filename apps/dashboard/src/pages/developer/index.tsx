import {
  fetchDeveloper,
  selectDeveloperError,
  selectHasLoadedDeveloper,
  selectIsDeveloperLoading,
} from "@stores/developer";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { selectCan } from "@stores/organization/selector";
import { PERMISSION } from "@stores/organization/type";
import { useEffect } from "react";
import { RetryState } from "@/components/LoadFailure";
import { PageSpinner } from "@/components/PageSpinner";
import { RevealedSecretBanner } from "@/components/RevealedSecret";
import { SettingsPage } from "@/components/SettingsPage";
import { useEphemeralSecret } from "@/hooks/useEphemeralSecret";
import { ApiKeysCard } from "./ApiKeysCard";
import { CliSessionsCard } from "./CliSessionsCard";
import { WebhooksCard } from "./WebhooksCard";

export function DeveloperSettings() {
  const dispatch = useAppDispatch();
  const isLoading = useAppSelector(selectIsDeveloperLoading);
  const hasLoaded = useAppSelector(selectHasLoadedDeveloper);
  const error = useAppSelector(selectDeveloperError);
  const { secret, reveal, clear } = useEphemeralSecret();
  const canWrite = useAppSelector(selectCan(PERMISSION.RESOURCES_WRITE));

  useEffect(() => {
    dispatch(fetchDeveloper());
  }, [dispatch]);

  return (
    <SettingsPage
      titleKey="page.settings.developer.title"
      descriptionKey="page.settings.developer.description"
    >
      {isLoading && !hasLoaded ? (
        <PageSpinner />
      ) : !hasLoaded && error ? (
        <RetryState
          message={error}
          onRetry={() => dispatch(fetchDeveloper())}
        />
      ) : (
        <>
          <RevealedSecretBanner secret={secret} onDismiss={clear} />
          {canWrite && <ApiKeysCard onReveal={reveal} />}
          <CliSessionsCard onReveal={reveal} />
          {canWrite && <WebhooksCard onReveal={reveal} />}
        </>
      )}
    </SettingsPage>
  );
}
