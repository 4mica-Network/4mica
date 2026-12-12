import { getPolicyAgents } from "@api/finance";
import type { PolicyScope } from "@stores/finance/type";
import { useEffect, useState } from "react";

interface AgentOption {
  value: string;
  title: string;
}

export const useAgentOptions = (
  scope: PolicyScope,
): { options: AgentOption[]; loading: boolean } => {
  const [options, setOptions] = useState<AgentOption[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (scope !== "AGENT") {
      setOptions([]);
      return;
    }
    let active = true;
    setLoading(true);
    getPolicyAgents()
      .then(({ items }) =>
        items.map((agent) => ({ value: agent.id, title: agent.name })),
      )
      .then((next) => active && setOptions(next))
      .catch(() => active && setOptions([]))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [scope]);

  return { options, loading };
};
