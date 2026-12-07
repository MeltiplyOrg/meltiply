import { useMemo, useState } from "react";
import { useWorkspace } from "@/context/workspace.context";
import { useSessionScope } from "@/hooks/use-session-scope";
import { usePlatformCapabilities } from "@/lib/queries";
import type { PlatformAccount, PlatformCapability } from "@/types";

export function useComposerTargets(composerIdentity: string, ownerProfileId: string | null) {
  const {
    brandProfiles,
    integrations,
    selectedChannelIds,
    toggleChannelSelection,
    setSelectedChannelIds,
  } = useWorkspace();
  const capabilitiesQuery = usePlatformCapabilities(useSessionScope());
  const [selectedProfileIds, setSelectedProfileIds] = useState<string[]>(() =>
    ownerProfileId ? [ownerProfileId] : [],
  );
  const [previousIdentity, setPreviousIdentity] = useState(composerIdentity);
  if (previousIdentity !== composerIdentity) {
    setPreviousIdentity(composerIdentity);
    setSelectedProfileIds(ownerProfileId ? [ownerProfileId] : []);
  }

  const platformByAccountId = useMemo<Record<string, string | undefined>>(() => {
    const byAccount: Record<string, string | undefined> = {};
    for (const channel of integrations) byAccount[channel.id] = channel.platform;
    return byAccount;
  }, [integrations]);

  const selectedChannels = useMemo(() => {
    const selectedIds = new Set(selectedChannelIds);
    const profileIds = new Set(selectedProfileIds);
    return integrations.filter(
      (channel: PlatformAccount) =>
        profileIds.has(channel.brand_profile_id) && selectedIds.has(channel.id),
    );
  }, [integrations, selectedProfileIds, selectedChannelIds]);

  const capabilityByPlatform = useMemo(() => {
    const byPlatform = new Map<string, PlatformCapability>();
    for (const capability of capabilitiesQuery.data ?? []) {
      const platform = capability.platform.toLowerCase();
      if (!byPlatform.has(platform)) byPlatform.set(platform, capability);
    }
    return byPlatform;
  }, [capabilitiesQuery.data]);

  return {
    selectedProfileIds,
    setSelectedProfileIds,
    brandProfiles,
    accounts: integrations,
    selectedChannelIds,
    toggleChannelSelection,
    setSelectedChannelIds,
    selectedChannels,
    platformByAccountId,
    capabilityByPlatform,
    capabilitiesPending: capabilitiesQuery.isPending,
  };
}
