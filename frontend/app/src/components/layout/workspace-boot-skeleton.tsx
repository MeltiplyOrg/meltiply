import { useI18n } from "@/lib/i18n";

export function WorkspaceBootSkeleton(): React.ReactElement {
  const { t } = useI18n();
  return (
    <div className="ws-boot" role="status" aria-busy="true">
      <span className="sr-only">{t("Loading Meltiply…")}</span>
      <div className="ws-boot-rail">
        <div className="ws-boot-brand">
          <i className="ws-boot-bar ws-boot-mark" />
          <i className="ws-boot-bar ws-boot-name" />
        </div>
        <i className="ws-boot-bar ws-boot-heading" />
        <i className="ws-boot-bar ws-boot-nav" />
        <i className="ws-boot-bar ws-boot-nav" />
      </div>
      <div className="ws-boot-main">
        <div className="ws-boot-topbar">
          <i className="ws-boot-bar ws-boot-crumb" />
          <i className="ws-boot-bar ws-boot-search" />
        </div>
        <div className="ws-boot-content">
          <i className="ws-boot-bar ws-boot-title" />
          <i className="ws-boot-bar ws-boot-subtitle" />
          <div className="ws-boot-toolbar">
            <i className="ws-boot-bar ws-boot-field" />
            <i className="ws-boot-bar ws-boot-chip" />
            <i className="ws-boot-bar ws-boot-chip" />
            <i className="ws-boot-bar ws-boot-switch" />
          </div>
          <div className="ws-boot-rows">
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
          </div>
        </div>
      </div>
    </div>
  );
}
