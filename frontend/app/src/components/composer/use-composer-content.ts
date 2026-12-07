import { useCallback, useState } from "react";
import type { TikTokPublishingRequirements } from "@/types";
import type { TikTokRequirements } from "./channel-drafts";
import type { ChannelOverrides } from "./composer-recovery";

export function useComposerContent() {
  const [sharedContent, setSharedContent] = useState("");
  const [channelOverrides, setChannelOverrides] = useState<ChannelOverrides>({});
  const [tiktokRequirements, setTikTokRequirements] = useState<TikTokRequirements>({});
  const handleRequirementsChange = useCallback(
    (channelId: string, requirements: TikTokPublishingRequirements | null) => {
      setTikTokRequirements((previous) =>
        previous[channelId] === requirements
          ? previous
          : { ...previous, [channelId]: requirements },
      );
    },
    [],
  );
  const reset = useCallback(() => {
    setSharedContent("");
    setChannelOverrides({});
  }, []);
  return {
    sharedContent,
    setSharedContent,
    channelOverrides,
    setChannelOverrides,
    tiktokRequirements,
    handleRequirementsChange,
    reset,
  };
}
