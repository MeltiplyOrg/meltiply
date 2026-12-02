import { setTimeout as delay } from "node:timers/promises";

export async function crash(compose, services, { attempts = 120, pause = () => delay(250) } = {}) {
  compose("kill", "-s", "SIGKILL", ...services);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const running = compose("ps", "--quiet", "--status", "running", ...services);
    if (running.toString().trim() === "") return;
    await pause();
  }
  throw new Error(`Containers still running after SIGKILL: ${services.join(", ")}`);
}
