import { useAppSelector } from "@stores/hooks";
import { selectCan } from "@stores/organization/selector";
import { PERMISSION } from "@stores/organization/type";
import type { ReactNode } from "react";
import { RoleRestricted } from "./RoleRestricted";

export function WriteRestricted({ children }: { children: ReactNode }) {
  const allowed = useAppSelector(selectCan(PERMISSION.RESOURCES_WRITE));
  return <RoleRestricted allowed={allowed}>{children}</RoleRestricted>;
}
