import { networksForEnvironment, PAYMENT_NETWORKS } from "@4mica/rules";
import { selectEnvironment } from "@stores/environment/selector";
import { environmentKind } from "@stores/environment/type";
import { useAppSelector } from "@stores/hooks";

export const useEnvironmentNetworks = () =>
  networksForEnvironment(environmentKind(useAppSelector(selectEnvironment)));

export const useNetworkOptions = () =>
  useEnvironmentNetworks().map((value) => ({
    value,
    title: PAYMENT_NETWORKS[value].label,
  }));
