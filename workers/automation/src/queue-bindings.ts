import type { AutomationEnv } from "./env";
import { workloadBindingNames, type WorkloadName } from "./queue-workloads";

const unavailableMessage = (workload: WorkloadName) =>
  workload.startsWith("publish-")
    ? `${workload.slice("publish-".length)} publish Queue binding is unavailable`
    : `${workload} Queue binding is unavailable`;

export function queueBindingFor(env: AutomationEnv, workload: WorkloadName): Queue<unknown> {
  const binding = env[workloadBindingNames[workload]];
  if (!binding) throw new Error(unavailableMessage(workload));
  return binding;
}
