import type { ReactNode } from "react";

export function RoleRestricted({
  allowed,
  children,
}: {
  allowed: boolean;
  children: ReactNode;
}) {
  return allowed ? children : null;
}
