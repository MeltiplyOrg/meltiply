import { z } from "zod";

import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";

const OnboardingProgress = z
  .strictObject({
    status: z.enum(["not_applicable", "in_progress", "completed"]).meta({
      description:
        "`not_applicable` marks an installation whose Owner predates\nonboarding and is never forced through setup.\n",
    }),
    workspace_name: z.string().nullable().meta({
      description:
        "Canonical shared Workspace name, or null when no Workspace exists\nyet. Reflects a rename performed in Settings.\n",
    }),
    workspace_named: z
      .boolean()
      .meta({ description: "True once the chosen setup name was applied to the Workspace." }),
    completed_at: z.string().nullable().meta({ format: "date-time" }),
    step: z.enum(["improvement", "ready"]).meta({
      description:
        "Optional screen the Owner reached. Persisted independently of\nconsent, attribution and completion, so a browser restart after\neither skipping or opting in resumes at the same screen.\n",
    }),
  })
  .meta({ id: "OnboardingProgress" });

const OnboardingSaveRequest = z
  .strictObject({
    step: z
      .enum(["improvement", "ready"], { error: "step must be `improvement` or `ready`." })
      .meta({
        description:
          "Optional screen to record. The step only advances, so a late write\nfrom an older tab never moves the journey backwards.\n",
      }),
  })
  .meta({
    id: "OnboardingSaveRequest",
    description: "Records the reached optional screen in one idempotent write.",
  });

export const getOnboarding = defineQuery({
  method: "get",
  path: "/onboarding",
  operationId: "getOnboarding",
  summary: "Read first-run setup progress",
  description:
    "Returns the resumable onboarding progress of the current Installation\nOwner. `not_applicable` marks an installation whose Owner predates\nonboarding (an upgrade): those Owners keep normal sign-in and are never\nforced through setup. `in_progress` is the resumable state after the\nfirst-run account exists and before the final screen is completed.\n`completed` is terminal; the Workspace name is thereafter changed\nthrough Workspace settings. Installation Owner only — the address is\nresolved from the live session, so authority follows ownership transfer.\n",
  params: noInput,
  query: noInput,
  status: 200,
  success: { description: "Current onboarding progress.", schema: OnboardingProgress },
  errors: [401, 403],
});

export const saveOnboarding = defineMutation({
  method: "patch",
  path: "/onboarding",
  operationId: "saveOnboarding",
  summary: "Save the reached setup screen",
  description:
    "Records optional-screen progress independently of reporting choices.\nThe step only advances, so an older tab cannot rewind the journey.\nCompleted onboarding returns `409 onboarding_complete`; upgraded\ninstallations return `409 onboarding_not_applicable`. Installation Owner only.\n",
  params: noInput,
  body: OnboardingSaveRequest,
  status: 200,
  success: { description: "Updated onboarding progress.", schema: OnboardingProgress },
  errors: [400, 401, 403, 409, 429],
});

export const completeOnboarding = defineMutation({
  method: "post",
  path: "/onboarding/complete",
  operationId: "completeOnboarding",
  summary: "Finish first-run setup",
  description:
    "Marks onboarding complete once the Owner enters the Workspace. Optional\nscreens, Channel connection, and teammate invitations are independent,\nso a skipped improvement screen or a failed connection cannot block\ncompletion. Completion never renames the Workspace and is idempotent:\nretries replay the stored response. Installation Owner only.\n",
  params: noInput,
  body: noInput,
  status: 200,
  success: { description: "Completed onboarding progress.", schema: OnboardingProgress },
  errors: [400, 401, 403, 429],
});

export const onboardingRoutes: RouteFamily = {
  tag: "Onboarding",
  prefix: "/onboarding",
  pathParameters: {},
  workspaceHeader: false,
  operations: [getOnboarding, saveOnboarding, completeOnboarding],
};
