import { SwitchRow } from "./provider-fields";
import { disclosesContent, type TikTokFieldProps } from "./tiktok-types";

export function TikTokDisclosure({ settings: tt, update, t, fieldId }: TikTokFieldProps) {
  const disclose = disclosesContent(tt);
  return (
    <>
      <SwitchRow
        id={`${fieldId}-disclose`}
        label={t("Disclose commercial content")}
        checked={disclose}
        onChange={(checked) => update("disclose", checked)}
      />
      {disclose && (
        <div className="flex flex-col gap-2">
          <SwitchRow
            id={`${fieldId}-organic`}
            label={t("Organic Brand")}
            checked={tt.brand_organic ?? false}
            onChange={(checked) => update("brand_organic", checked)}
          />
          <SwitchRow
            id={`${fieldId}-brand`}
            label={t("Brand Content")}
            checked={tt.brand_content ?? false}
            disabled={tt.privacy_level === "SELF_ONLY" && tt.brand_content !== true}
            onChange={(checked) => update("brand_content", checked)}
          />
          <p className="text-xs text-ink-3">{t("Branded content cannot be private.")}</p>
          {(tt.brand_content || tt.brand_organic) && (
            <p className="text-xs text-ink-2">
              {tt.brand_content
                ? t("Your post will be labeled Paid partnership.")
                : t("Your post will be labeled Promotional content.")}
            </p>
          )}
        </div>
      )}
    </>
  );
}

export function TikTokTerms({ settings: tt, t }: Pick<TikTokFieldProps, "settings" | "t">) {
  return (
    <>
      <p className="text-xs text-ink-2">
        {t("By posting, you agree to TikTok's")}{" "}
        {disclosesContent(tt) && tt.brand_content && (
          <>
            <a
              className="text-accent-ink underline"
              href="https://www.tiktok.com/legal/page/global/bc-policy/en"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("Branded Content Policy")}
            </a>
            {" · "}
          </>
        )}
        <a
          className="text-accent-ink underline"
          href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"
          target="_blank"
          rel="noopener noreferrer"
        >
          {t("Music Usage Confirmation")}
        </a>
      </p>
      <p className="text-xs text-ink-3">
        {t("TikTok may take a few minutes to process your post.")}
      </p>
    </>
  );
}
