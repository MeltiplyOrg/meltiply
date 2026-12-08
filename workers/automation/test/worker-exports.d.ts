import type * as AutomationWorkerModule from "../src/index";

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
