const trailingDotPattern = /\.$/;
const neonEndpointPattern = /^ep-[a-z0-9-]+(?:-pooler)?$/;
const poolerSuffixPattern = /-pooler$/;

export const queueBindings = {
  analytics: "ANALYTICS_QUEUE",
  "asset-processing": "ASSET_PROCESSING_QUEUE",
  "channel-revocation": "CHANNEL_REVOCATION_QUEUE",
  comments: "COMMENTS_QUEUE",
  notifications: "NOTIFICATIONS_QUEUE",
  "publish-facebook": "FACEBOOK_PUBLISH_QUEUE",
  "publish-instagram": "INSTAGRAM_PUBLISH_QUEUE",
  "publish-threads": "THREADS_PUBLISH_QUEUE",
  "publish-tiktok": "TIKTOK_PUBLISH_QUEUE",
  "publish-youtube": "YOUTUBE_PUBLISH_QUEUE",
  replies: "REPLIES_QUEUE",
  "token-refresh": "TOKEN_REFRESH_QUEUE",
};

export function normalizeNeonDatabaseHostname(hostname) {
  const labels = hostname.toLowerCase().replace(trailingDotPattern, "").split(".");
  if (
    labels.length < 4 ||
    labels.at(-2) !== "neon" ||
    labels.at(-1) !== "tech" ||
    !neonEndpointPattern.test(labels[0])
  ) {
    throw new Error("database URL must target a Neon endpoint hostname");
  }
  labels[0] = labels[0].replace(poolerSuffixPattern, "");
  return labels.join(".");
}

function validatedDatabaseUrl(value, name) {
  const connectionString = value?.trim();
  if (!connectionString) throw new Error(`${name} is required`);
  if (connectionString !== value) throw new Error(`${name} has surrounding space`);
  let parsed;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error(`${name} must be a valid PostgreSQL URL`);
  }
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !parsed.username ||
    !parsed.password ||
    !parsed.hostname ||
    parsed.pathname === "/" ||
    !["require", "verify-ca", "verify-full"].includes(parsed.searchParams.get("sslmode") ?? "")
  ) {
    throw new Error(`${name} must be a complete TLS PostgreSQL URL`);
  }
  return {
    connectionString,
    hostname: normalizeNeonDatabaseHostname(parsed.hostname),
  };
}

export function validateDatabaseEnvironment(environment) {
  const system = validatedDatabaseUrl(
    environment.MELTIPLY_SYSTEM_DATABASE_URL,
    "MELTIPLY_SYSTEM_DATABASE_URL",
  );
  if (environment.MELTIPLY_AUTHENTICATED_DATABASE_URL !== undefined) {
    const authenticated = validatedDatabaseUrl(
      environment.MELTIPLY_AUTHENTICATED_DATABASE_URL,
      "MELTIPLY_AUTHENTICATED_DATABASE_URL",
    );
    if (authenticated.hostname !== system.hostname) {
      throw new Error("authenticated and system database URLs must target the same Neon endpoint");
    }
  }
  return system.connectionString;
}
