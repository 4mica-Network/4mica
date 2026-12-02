import type { Permission } from "@stores/organization/type";

export const onlyAssignable = (
  selected: Permission[],
  assignable: Permission[],
): Permission[] => selected.filter((item) => assignable.includes(item));
