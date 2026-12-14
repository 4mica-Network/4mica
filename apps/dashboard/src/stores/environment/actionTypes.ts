import { mirrorKeys } from "@stores/utils";

const environmentActions = mirrorKeys([
  "SWITCH_ENVIRONMENT_REQUESTED",
  "ENVIRONMENT_SET",
] as const);

export default environmentActions;
