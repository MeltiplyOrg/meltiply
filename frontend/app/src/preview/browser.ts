import { setupWorker } from "msw/browser";
import { HttpNetworkFrame } from "msw/experimental";
import { createPreviewHandlers } from "./handlers";
import { activePreviewOptions } from "./scenarios";

const apiPathPattern = /^\/api(?:\/|$)/;

export async function startPreview(): Promise<void> {
  const worker = setupWorker(...createPreviewHandlers(activePreviewOptions));
  await worker.start({
    quiet: true,
    serviceWorker: { url: "/mockServiceWorker.js" },
    onUnhandledFrame({ frame, defaults }) {
      if (!(frame instanceof HttpNetworkFrame)) {
        defaults.error();
        return;
      }
      const url = new URL(frame.data.request.url);
      if (url.origin !== window.location.origin || apiPathPattern.test(url.pathname))
        defaults.error();
    },
  });
}
