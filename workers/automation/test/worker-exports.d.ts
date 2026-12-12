import type * as AutomationWorkerModule from "../test-support/worker-entry";

declare global {
  namespace Cloudflare {
    interface Env {
      ENVIRONMENT: string;
      VERSION: string;
    }
    interface GlobalProps {
      mainModule: typeof AutomationWorkerModule;
    }
  }
}
