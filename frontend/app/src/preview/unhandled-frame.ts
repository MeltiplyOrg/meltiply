import { HttpNetworkFrame } from "msw/experimental";
import type { StartOptions } from "msw/browser";

const apiPathPattern = /^\/api(?:\/|$)/;

type UnhandledFrameHandler = Extract<StartOptions["onUnhandledFrame"], (...args: never[]) => void>;
type UnhandledFrameHandlerArgs = Parameters<UnhandledFrameHandler>[0];
type PreviewNetworkFrame = UnhandledFrameHandlerArgs["frame"];

type UnhandledFrameArgs = UnhandledFrameHandlerArgs;

function shouldRejectPreviewFrame(frame: PreviewNetworkFrame, origin: string): boolean {
  if (!(frame instanceof HttpNetworkFrame)) return true;
  const url = new URL(frame.data.request.url);
  return url.origin !== origin || apiPathPattern.test(url.pathname);
}

async function rejectPreviewFrame({ defaults }: UnhandledFrameArgs): Promise<never> {
  await Promise.resolve(defaults.error());
  throw new Error("Unhandled UI preview network frame");
}

export async function handleUnhandledPreviewFrame(
  args: UnhandledFrameArgs,
  origin = window.location.origin,
): Promise<void> {
  if (shouldRejectPreviewFrame(args.frame, origin)) await rejectPreviewFrame(args);
}
