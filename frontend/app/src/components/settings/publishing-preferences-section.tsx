import { errorMessage } from "@meltiply/domain";
import React, { useId, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";

import { useSessionScope } from "@/hooks/use-session-scope";
import { useI18n } from "@/lib/i18n";
import { usePublishingPreferences, useUpdatePublishingPreferences } from "@/lib/queries";
import { QueueTimezonePicker } from "@/components/posts/queue-timezone-picker";
import { toast } from "@meltiply/ui/toast";
import { Alert } from "@meltiply/ui/alert";
import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";
import { MeasuredSkeleton } from "@meltiply/ui/measured-skeleton";
import { Switch } from "@meltiply/ui/switch";
import { Textarea } from "@meltiply/ui/textarea";
import type {
  PublishingPreferences,
  PublishingPreferencesUpdate,
  SignatureTemplate,
} from "@/types";

const MAX_TEMPLATES = 10;

function templateFieldId(template: Pick<SignatureTemplate, "id">, suffix: string): string {
  return `signature-${template.id}-${suffix}`;
}

function draftOf(data: PublishingPreferences | undefined): PublishingPreferencesUpdate | null {
  return data
    ? {
        notifications: data.notifications,
        signature_templates: data.signature_templates,
        timezone: data.timezone,
      }
    : null;
}

function validateEmailNotifications(
  draft: PublishingPreferencesUpdate,
  t: (message: string) => string,
): string | null {
  const email = draft.notifications.channels.email;
  if (!email.enabled) return null;
  if (email.recipients.length === 0) return t("Add at least one recipient before enabling email.");
  if (email.recipients.some((recipient) => recipient.trim().length === 0)) {
    return t("Enter an email address for every recipient.");
  }
  return null;
}

function EmailRecipientRow({
  fieldId,
  index,
  recipient,
  emailError,
  saving,
  onPatchRecipient,
  onRemoveRecipient,
}: {
  fieldId: string;
  index: number;
  recipient: string;
  emailError: string | null;
  saving: boolean;
  onPatchRecipient: (index: number, recipient: string) => void;
  onRemoveRecipient: (index: number) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-end gap-2">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <label htmlFor={`${fieldId}-recipient-${index}`} className="text-xs font-medium text-ink-3">
          {t("Recipient {number}", { number: index + 1 })}
        </label>
        <Input
          id={`${fieldId}-recipient-${index}`}
          type="email"
          autoComplete="email"
          inputMode="email"
          maxLength={254}
          value={recipient}
          aria-invalid={emailError !== null && recipient.trim().length === 0 ? true : undefined}
          disabled={saving}
          placeholder="name@example.com"
          onChange={(event) => onPatchRecipient(index, event.target.value)}
        />
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t("Remove recipient {number}", { number: index + 1 })}
        disabled={saving}
        onClick={() => onRemoveRecipient(index)}
      >
        <Trash2 className="size-4" />
      </Button>
    </div>
  );
}

interface EmailNotificationFieldProps {
  email: PublishingPreferencesUpdate["notifications"]["channels"]["email"];
  emailAvailable: boolean;
  emailError: string | null;
  saving: boolean;
  onToggle: (checked: boolean) => void;
  onPatchRecipient: (index: number, recipient: string) => void;
  onRemoveRecipient: (index: number) => void;
  onAddRecipient: () => void;
}

function EmailNotificationField({
  email,
  emailAvailable,
  emailError,
  saving,
  onToggle,
  onPatchRecipient,
  onRemoveRecipient,
  onAddRecipient,
}: EmailNotificationFieldProps) {
  const { t } = useI18n();
  const fieldId = useId();
  return (
    <div className="rounded-control border border-line p-3">
      <label className="flex min-h-11 items-center justify-between gap-4">
        <span className="text-sm">
          {t("Email")}
          <span className="block text-xs text-ink-3">
            {emailAvailable
              ? t("Send alerts to one or more email addresses.")
              : t("Email delivery is not configured for this installation.")}
          </span>
        </span>
        <Switch
          aria-label={t("Email notifications")}
          checked={emailAvailable && email.enabled}
          disabled={saving || !emailAvailable}
          onCheckedChange={onToggle}
        />
      </label>
      {emailAvailable && email.enabled && (
        <div className="mt-3 space-y-3 border-t border-line pt-3">
          <div>
            <p className="text-xs font-medium text-ink-3">{t("Email recipients")}</p>
            <p className="mt-1 text-xs text-ink-2">
              {t("The first recipient appears in To; the rest are blind-copied.")}
            </p>
          </div>
          {email.recipients.map((recipient, index) => (
            <EmailRecipientRow
              key={index}
              fieldId={fieldId}
              index={index}
              recipient={recipient}
              emailError={emailError}
              saving={saving}
              onPatchRecipient={onPatchRecipient}
              onRemoveRecipient={onRemoveRecipient}
            />
          ))}
          {email.recipients.length === 0 && (
            <p className="text-xs text-ink-2">
              {t("Add at least one recipient before enabling email.")}
            </p>
          )}
          {emailError && (
            <p role="alert" className="text-xs text-red">
              {emailError}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving || email.recipients.length >= 20}
            onClick={onAddRecipient}
          >
            <Plus className="size-4" />
            {t("Add recipient")}
          </Button>
        </div>
      )}
    </div>
  );
}

export function PublishingPreferencesSection(): React.ReactElement {
  const { t } = useI18n();
  const scope = useSessionScope();
  const query = usePublishingPreferences(scope);
  const update = useUpdatePublishingPreferences(scope);
  const [edited, setEdited] = useState<{
    source: typeof query.data;
    value: PublishingPreferencesUpdate;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const browserTimeZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const draft: PublishingPreferencesUpdate | null =
    edited && edited.source === query.data ? edited.value : draftOf(query.data);

  function setDraft(
    updater: (current: PublishingPreferencesUpdate | null) => PublishingPreferencesUpdate | null,
  ) {
    setEdited((previous) => {
      const base =
        previous && previous.source === query.data ? previous.value : draftOf(query.data);
      const next = updater(base);
      return next !== null && query.data ? { source: query.data, value: next } : previous;
    });
  }

  if (query.error) {
    return <Alert variant="destructive">{t("Publishing preferences could not be loaded.")}</Alert>;
  }
  if (query.isPending || draft === null) {
    return (
      <MeasuredSkeleton
        label={t("Loading publishing preferences…")}
        sample={
          <div className="space-y-4">
            <div className="h-24 rounded-card border border-line bg-surface p-4">
              <span className="block h-4 w-44 rounded-chip bg-muted" />
              <span className="mt-3 block h-3 w-64 max-w-full rounded-chip bg-muted" />
            </div>
            <div className="h-40 rounded-card border border-line bg-surface p-4">
              <span className="block h-4 w-52 rounded-chip bg-muted" />
              <span className="mt-3 block h-3 w-72 max-w-full rounded-chip bg-muted" />
              <span className="mt-5 block h-16 rounded-control bg-muted" />
            </div>
          </div>
        }
      />
    );
  }

  const emailAvailable = query.data?.email_available ?? false;
  const usesDeviceTimeZone = draft.timezone === null;
  const displayTimeZone = draft.timezone ?? browserTimeZone;

  function patchTemplate(index: number, patch: Partial<SignatureTemplate>) {
    setDraft((current) =>
      current === null
        ? current
        : {
            ...current,
            signature_templates: current.signature_templates.map((template, position) =>
              position === index ? { ...template, ...patch } : template,
            ),
          },
    );
  }

  function moveTemplate(index: number, direction: -1 | 1) {
    setDraft((current) => {
      if (current === null) return current;
      const target = index + direction;
      if (target < 0 || target >= current.signature_templates.length) return current;
      const templates = [...current.signature_templates];
      const [moved] = templates.splice(index, 1);
      if (!moved) return current;
      templates.splice(target, 0, moved);
      return { ...current, signature_templates: templates };
    });
  }

  function removeTemplate(index: number) {
    setDraft((current) => {
      if (current === null) return current;
      const removed = current.signature_templates[index];
      const templates = current.signature_templates.filter((_, position) => position !== index);
      if (removed?.is_default && templates[0]) {
        templates[0] = { ...templates[0], is_default: true };
      }
      return { ...current, signature_templates: templates };
    });
  }

  function addTemplate() {
    setDraft((current) => {
      if (current === null || current.signature_templates.length >= MAX_TEMPLATES) return current;
      const template: SignatureTemplate = {
        body: "",
        id: crypto.randomUUID(),
        is_default: current.signature_templates.length === 0,
        name: "",
        position: current.signature_templates.length,
      };
      return { ...current, signature_templates: [...current.signature_templates, template] };
    });
  }

  function addRecipient() {
    setDraft((current) => {
      const email = current?.notifications.channels.email;
      if (current === null || !email || email.recipients.length >= 20) return current;
      return {
        ...current,
        notifications: {
          ...current.notifications,
          channels: { email: { ...email, recipients: [...email.recipients, ""] } },
        },
      };
    });
  }

  function patchRecipient(index: number, recipient: string) {
    setDraft((current) => {
      const email = current?.notifications.channels.email;
      if (current === null || !email) return current;
      return {
        ...current,
        notifications: {
          ...current.notifications,
          channels: {
            email: {
              ...email,
              recipients: email.recipients.map((value, position) =>
                position === index ? recipient : value,
              ),
            },
          },
        },
      };
    });
  }

  function removeRecipient(index: number) {
    setDraft((current) => {
      const email = current?.notifications.channels.email;
      if (current === null || !email) return current;
      return {
        ...current,
        notifications: {
          ...current.notifications,
          channels: {
            email: {
              ...email,
              recipients: email.recipients.filter((_, position) => position !== index),
            },
          },
        },
      };
    });
  }

  async function save() {
    if (draft === null || saving) return;
    const email = draft.notifications.channels.email;
    const recipientError = validateEmailNotifications(draft, t);
    if (recipientError) {
      setEmailError(recipientError);
      toast(recipientError, { description: recipientError, variant: "error" });
      return;
    }
    setEmailError(null);
    setSaving(true);
    try {
      const templates = draft.signature_templates.map((template, position) => ({
        ...template,
        position,
      }));
      await update.mutateAsync({
        notifications: {
          ...draft.notifications,
          channels: {
            email: {
              enabled: emailAvailable ? email.enabled : false,
              recipients: email.recipients,
            },
          },
        },
        signature_templates: templates,
        timezone: draft.timezone,
      });
      toast(t("Publishing preferences saved"), {
        description: t("Scheduling and displayed dates now use these choices."),
        variant: "success",
      });
    } catch (cause) {
      toast(t("Publishing preferences could not be saved"), {
        description: errorMessage(cause, t("Try again in a moment.")),
        variant: "error",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-8" aria-label={t("Publishing preferences")}>
      <div className="space-y-4">
        <div>
          <h2 className="text-(length:--font-size-ui) font-semibold">{t("Publishing timezone")}</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-2">
            {t(
              "New schedules interpret wall-clock input in this timezone. Existing schedules keep their stored instant.",
            )}
          </p>
        </div>
        <label className="flex min-h-11 items-center justify-between gap-4 rounded-control border border-line px-3 py-2">
          <span className="text-sm">{t("Use this device's timezone")}</span>
          <Switch
            aria-label={t("Use this device's timezone")}
            checked={usesDeviceTimeZone}
            onCheckedChange={(checked) =>
              setDraft((current) =>
                current === null
                  ? current
                  : { ...current, timezone: checked ? null : displayTimeZone },
              )
            }
          />
        </label>
        {!usesDeviceTimeZone && (
          <QueueTimezonePicker
            value={displayTimeZone}
            label={t("Publishing timezone")}
            disabled={saving}
            onChange={(timezone) =>
              setDraft((current) => (current === null ? current : { ...current, timezone }))
            }
          />
        )}
        <p className="text-xs text-ink-3">
          {t(
            "Spring-forward gaps move forward by the missing hour; repeated fall-back times use the earlier occurrence.",
          )}
        </p>
      </div>

      <div className="space-y-4 border-t border-line pt-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-(length:--font-size-ui) font-semibold">{t("Signatures")}</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-2">
              {t(
                "Signatures are appended to new Posts. Use {brand_profile}, {platform}, and {channel} placeholders; saved Posts keep the signature they stored.",
              )}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving || draft.signature_templates.length >= MAX_TEMPLATES}
            onClick={addTemplate}
          >
            <Plus className="size-4" />
            {t("Add signature")}
          </Button>
        </div>
        {draft.signature_templates.length === 0 ? (
          <p className="text-sm text-ink-3">{t("No signatures configured.")}</p>
        ) : (
          <ol className="space-y-4">
            {draft.signature_templates.map((template, index) => (
              <li
                key={template.id}
                className="space-y-3 rounded-card border border-line bg-surface p-4"
              >
                <div className="flex flex-wrap items-end gap-3">
                  <div className="flex min-w-48 flex-1 flex-col gap-1.5">
                    <label
                      htmlFor={templateFieldId(template, "name")}
                      className="text-xs font-medium text-ink-3"
                    >
                      {t("Template name")}
                    </label>
                    <Input
                      id={templateFieldId(template, "name")}
                      value={template.name}
                      maxLength={80}
                      disabled={saving}
                      onChange={(event) => patchTemplate(index, { name: event.target.value })}
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={template.is_default ? "secondary" : "outline"}
                    aria-pressed={template.is_default}
                    disabled={saving}
                    onClick={() =>
                      setDraft((current) =>
                        current === null
                          ? current
                          : {
                              ...current,
                              signature_templates: current.signature_templates.map(
                                (candidate, position) => ({
                                  ...candidate,
                                  is_default: position === index,
                                }),
                              ),
                            },
                      )
                    }
                  >
                    {t("Default")}
                  </Button>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t("Move signature up")}
                      disabled={saving || index === 0}
                      onClick={() => moveTemplate(index, -1)}
                    >
                      <ArrowUp className="size-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t("Move signature down")}
                      disabled={saving || index === draft.signature_templates.length - 1}
                      onClick={() => moveTemplate(index, 1)}
                    >
                      <ArrowDown className="size-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t("Delete signature")}
                      disabled={saving}
                      onClick={() => removeTemplate(index)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor={templateFieldId(template, "body")}
                    className="text-xs font-medium text-ink-3"
                  >
                    {t("Signature text")}
                  </label>
                  <Textarea
                    id={templateFieldId(template, "body")}
                    value={template.body}
                    maxLength={1000}
                    rows={3}
                    disabled={saving}
                    placeholder={t("Follow {brand_profile} on {platform}: {channel}")}
                    onChange={(event) => patchTemplate(index, { body: event.target.value })}
                  />
                  <span className="self-end text-(length:--font-size-micro) text-ink-3">
                    {template.body.length}/1000
                  </span>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="space-y-4 border-t border-line pt-6">
        <div>
          <h2 className="text-(length:--font-size-ui) font-semibold">{t("Notifications")}</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-2">
            {t(
              "Delivery is durable and retried. An untouched installation sends nothing until you enable an event.",
            )}
          </p>
        </div>
        <div className="space-y-2">
          {(
            [
              ["publication_failed", t("Publication failed")],
              ["channel_disconnected", t("Channel needs reconnecting")],
            ] as const
          ).map(([event, label]) => (
            <label
              key={event}
              className="flex min-h-11 items-center justify-between gap-4 rounded-control border border-line px-3 py-2"
            >
              <span className="text-sm">{label}</span>
              <Switch
                aria-label={label}
                checked={draft.notifications.events[event]}
                disabled={saving}
                onCheckedChange={(checked) =>
                  setDraft((current) =>
                    current === null
                      ? current
                      : {
                          ...current,
                          notifications: {
                            ...current.notifications,
                            events: { ...current.notifications.events, [event]: checked },
                          },
                        },
                  )
                }
              />
            </label>
          ))}
          <EmailNotificationField
            email={draft.notifications.channels.email}
            emailAvailable={emailAvailable}
            emailError={emailError}
            saving={saving}
            onToggle={(checked) =>
              setDraft((current) =>
                current === null
                  ? current
                  : {
                      ...current,
                      notifications: {
                        ...current.notifications,
                        channels: {
                          email: {
                            ...current.notifications.channels.email,
                            enabled: checked,
                          },
                        },
                      },
                    },
              )
            }
            onPatchRecipient={(index, recipient) => {
              setEmailError(null);
              patchRecipient(index, recipient);
            }}
            onRemoveRecipient={(index) => {
              setEmailError(null);
              removeRecipient(index);
            }}
            onAddRecipient={addRecipient}
          />
        </div>
      </div>

      <div className="flex justify-end border-t border-line pt-4">
        <Button type="button" disabled={saving} onClick={() => void save()}>
          {saving ? t("Saving…") : t("Save preferences")}
        </Button>
      </div>
    </section>
  );
}
