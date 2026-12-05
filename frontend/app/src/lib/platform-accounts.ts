import type { PlatformAccount } from "@/types";

export function platformAccountName(account: PlatformAccount): string {
  return account.display_name ?? account.platform_user_id;
}

export function platformAccountUnavailableReason(account: PlatformAccount): string | null {
  if (account.connection_status === "revoked") return "Channel is currently disabled";
  if (account.connection_status === "expired" || account.connection_status === "reconnect_required")
    return "Authentication expired — reconnection required";
  return null;
}
