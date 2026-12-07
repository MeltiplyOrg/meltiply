import { setupWorker } from "msw/browser";
import { createPreviewHandlers } from "./handlers";
import { activePreviewOptions } from "./scenarios";
import { handleUnhandledPreviewFrame } from "./unhandled-frame";

export async function startPreview(): Promise<void> {
  const worker = setupWorker(...createPreviewHandlers(activePreviewOptions));
  /* oxlint-disable landmines/strict-msw -- the custom callback preserves the printout, then rejects the frame. */
  await worker.start({
    quiet: true,
    serviceWorker: { url: "/mockServiceWorker.js" },
    onUnhandledFrame: handleUnhandledPreviewFrame,
  });
  /* oxlint-enable landmines/strict-msw */
}
