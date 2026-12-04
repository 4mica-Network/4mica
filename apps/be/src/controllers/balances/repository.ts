import { type PaymentNetwork, prisma } from "@4mica/db";
import type { OwnerScope } from "@controllers/shared";

export const activeWalletsOn = (scope: OwnerScope, network: PaymentNetwork) =>
  prisma.wallet.findMany({
    where: { ...scope, network, status: "ACTIVE" },
    select: { id: true, label: true, address: true, role: true },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
  });
