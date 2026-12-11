import React, { useState } from "react";

import { Button } from "@meltiply/ui/button";
import { Textarea } from "@meltiply/ui/textarea";

import { useI18n } from "@/lib/i18n";

export function formatStorage(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = "B";
  for (const next of units) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

export function ReasonAction({
  busy,
  label,
  onConfirm,
}: {
  busy: boolean;
  label: string;
  onConfirm: (reason: string) => void;
}) {
  const { t } = useI18n();
  const fieldId = React.useId().replaceAll(":", "");
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [showError, setShowError] = useState(false);
  const trimmed = reason.trim();

  return (
    <div className="flex flex-col gap-2">
      <Button
        disabled={busy}
        onClick={() => setOpen((value) => !value)}
        type="button"
        variant="outline"
      >
        {label}
      </Button>
      {open ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-canvas p-3">
          <label className="text-sm font-medium" htmlFor={fieldId}>
            {t("Reason (required)")}
          </label>
          <Textarea
            id={fieldId}
            maxLength={500}
            onChange={(event) => {
              setReason(event.target.value);
              setShowError(false);
            }}
            value={reason}
          />
          {showError ? (
            <p className="text-sm text-destructive" role="alert">
              {t("Reason is required.")}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button
              disabled={busy}
              onClick={() => {
                if (trimmed.length === 0 || trimmed.length > 500) {
                  setShowError(true);
                  return;
                }
                onConfirm(trimmed);
                setOpen(false);
                setReason("");
              }}
              type="button"
            >
              {t("Confirm")}
            </Button>
            <Button disabled={busy} onClick={() => setOpen(false)} type="button" variant="outline">
              {t("Cancel")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
