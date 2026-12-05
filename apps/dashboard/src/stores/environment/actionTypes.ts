import { mirrorKeys } from "@stores/utils";

const environmentActionTypes = mirrorKeys([
  "SWITCH_ENVIRONMENT_REQUESTED",
  "ENVIRONMENT_SET",
] as const);

export default environmentActionTypes;
