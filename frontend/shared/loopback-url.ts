const trailingDotsPattern = /\.+$/;
const loopbackHostPattern =
  /^(?:(?:.*\.)?localhost|127(?:\.\d+){3}|\[::1\]|\[::ffff:7f[\da-f]{2}:[\da-f]{1,4}\])$/;

export const isLoopbackUrl = (url: URL) =>
  loopbackHostPattern.test(url.hostname.toLowerCase().replace(trailingDotsPattern, ""));
