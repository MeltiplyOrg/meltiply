import type * as ApiWorkerModule from "../src/index";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof ApiWorkerModule;
    }
  }
}
