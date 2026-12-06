import { isUuid } from "@meltiply/domain";
import { Predicate } from "effect";
import { z } from "zod";

import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";

const nonBlankTextPattern = /^(?=.*\S)[^\x00-\x1F\x7F]+$/;
const textRule = (field: string, maximum: number) =>
  `${field} must contain 1 to ${maximum} non-control characters and cannot be blank.`;
const nameRule = textRule("name", 100);
const descriptionRule = textRule("description", 280);

const name = z
  .string({ error: "name must be a string." })
  .min(1, nameRule)
  .max(100, nameRule)
  .regex(nonBlankTextPattern, nameRule);

const description = z
  .string({ error: "description must be a string or null." })
  .max(280, descriptionRule)
  .regex(nonBlankTextPattern, descriptionRule)
  .nullable();

export const BrandProfileColor = z
  .enum(
    [
      "#b91c1c",
      "#991b1b",
      "#7f1d1d",
      "#c2410c",
      "#9a3412",
      "#7c2d12",
      "#b45309",
      "#92400e",
      "#78350f",
      "#a16207",
      "#854d0e",
      "#713f12",
      "#4d7c0f",
      "#3f6212",
      "#365314",
      "#15803d",
      "#166534",
      "#14532d",
      "#0f766e",
      "#115e59",
      "#134e4a",
      "#0e7490",
      "#155e75",
      "#164e63",
      "#0369a1",
      "#075985",
      "#0c4a6e",
      "#1d4ed8",
      "#1e40af",
      "#1e3a8a",
      "#4338ca",
      "#3730a3",
      "#312e81",
      "#6d28d9",
      "#5b21b6",
      "#4c1d95",
      "#7e22ce",
      "#6b21a8",
      "#581c87",
      "#a21caf",
      "#86198f",
      "#701a75",
      "#be185d",
      "#9d174d",
      "#831843",
      "#be123c",
      "#9f1239",
      "#881337",
      "#374151",
      "#1f2937",
      "#111827",
    ],
    {
      error: (issue) =>
        Predicate.isString(issue.input) ? "color is invalid." : "color must be a string.",
    },
  )
  .meta({
    description:
      "Fixed accessible palette for Brand Profile color labels. Labels are\nlowercase hex values chosen for legible contrast in the interface;\narbitrary custom colors are not accepted.\n",
    id: "BrandProfileColor",
  });

const timestamp = z.string().meta({ format: "date-time" });
const nullableTimestamp = z.string().nullable();

export const BrandProfile = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    org_id: z
      .string()
      .meta({ description: "Workspace that owns this Brand Profile.", format: "uuid" }),
    name: name.meta({
      description:
        "Display name; unique within the workspace after normalization and\nstays reserved while the profile is soft-deleted.\n",
    }),
    description: description.meta({
      description: "Optional short plain-text profile summary; null when not provided.",
    }),
    color: BrandProfileColor,
    deleted_at: nullableTimestamp.meta({
      description: "Set when the profile was soft-deleted; null while active.",
      format: "date-time",
    }),
    purge_at: nullableTimestamp.meta({
      description:
        "Scheduled permanent deletion of the profile and all its owned\ndata, seven days after deleted_at; null while active.\n",
      format: "date-time",
    }),
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "BrandProfile" });

const BrandProfileListResponse = z
  .strictObject({ profiles: z.array(BrandProfile) })
  .meta({ id: "BrandProfileListResponse" });

const CreateBrandProfileRequest = z
  .strictObject({ name, description: description.optional(), color: BrandProfileColor })
  .meta({ id: "CreateBrandProfileRequest" });

const UpdateBrandProfileRequest = z
  .strictObject({
    name: name.optional(),
    description: description.optional(),
    color: BrandProfileColor.optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    error: "At least one of name, description, or color must be provided.",
  })
  .meta({ id: "UpdateBrandProfileRequest", minProperties: 1 });

export type BrandProfile = z.output<typeof BrandProfile>;
export type CreateBrandProfileInput = z.output<typeof CreateBrandProfileRequest>;
export type UpdateBrandProfileInput = z.output<typeof UpdateBrandProfileRequest>;

const profileParams = z.object({
  profile_id: z
    .string()
    .refine(isUuid, "profile_id must be a valid UUID.")
    .meta({ description: "Brand Profile UUID within the active workspace.", format: "uuid" }),
});

export const listBrandProfiles = defineQuery({
  method: "get",
  path: "/brand-profiles",
  operationId: "listBrandProfiles",
  summary: "List active brand profiles",
  description:
    "Returns every active Brand Profile in the active workspace, ordered by\nname. Soft-deleted profiles are excluded; workspace admins list them\nthrough GET /brand-profiles/deleted.\n",
  params: noInput,
  query: noInput,
  status: 200,
  success: { description: "Active brand profiles.", schema: BrandProfileListResponse },
  errors: [401],
});

export const createBrandProfile = defineMutation({
  method: "post",
  path: "/brand-profiles",
  operationId: "createBrandProfile",
  summary: "Create a brand profile",
  description:
    "Creates an active Brand Profile in the active workspace. The name must\nnormalize uniquely within the workspace, including names reserved by\nsoft-deleted profiles awaiting purge. Requires the workspace admin\nrole.\n",
  params: noInput,
  body: CreateBrandProfileRequest,
  status: 201,
  success: { description: "Created brand profile.", schema: BrandProfile },
  errors: [400, 401, 403, 409, 422, 429],
});

export const listDeletedBrandProfiles = defineQuery({
  method: "get",
  path: "/brand-profiles/deleted",
  operationId: "listDeletedBrandProfiles",
  summary: "List soft-deleted brand profiles",
  description:
    "Returns soft-deleted Brand Profiles still inside their retention\nwindow, ordered by deletion time. Requires the workspace admin role.\n",
  params: noInput,
  query: noInput,
  status: 200,
  success: {
    description: "Soft-deleted brand profiles awaiting purge.",
    schema: BrandProfileListResponse,
  },
  errors: [401, 403],
});

export const getBrandProfile = defineQuery({
  method: "get",
  path: "/brand-profiles/{profile_id}",
  operationId: "getBrandProfile",
  summary: "Get a brand profile",
  description:
    "Returns one Brand Profile. Soft-deleted profiles resolve only for\nworkspace admins; other members receive 404.\n",
  params: profileParams,
  query: noInput,
  status: 200,
  success: { description: "Brand profile.", schema: BrandProfile },
  errors: [401, 404],
});

export const updateBrandProfile = defineMutation({
  method: "patch",
  path: "/brand-profiles/{profile_id}",
  operationId: "updateBrandProfile",
  summary: "Rename or recolor a brand profile",
  description:
    "Updates an active Brand Profile's name or color label. The name must\nnormalize uniquely within the workspace, including names reserved by\nsoft-deleted profiles awaiting purge. Requires the workspace admin\nrole; soft-deleted profiles must be restored before they can change.\n",
  params: profileParams,
  body: UpdateBrandProfileRequest,
  status: 200,
  success: { description: "Updated brand profile.", schema: BrandProfile },
  errors: [400, 401, 403, 404, 409, 422, 429],
});

const profileStateChange = {
  params: profileParams,
  body: noInput,
  status: 200,
  errors: [401, 403, 404, 409, 429],
} as const;

export const deleteBrandProfile = defineMutation({
  ...profileStateChange,
  method: "delete",
  path: "/brand-profiles/{profile_id}",
  operationId: "deleteBrandProfile",
  summary: "Permanently delete a brand profile",
  description:
    "Permanently removes a Brand Profile and its profile-owned data. Its\nChannels are locally disconnected first so provider revocation can run\nfrom the durable outbox. Requires the workspace admin role.\n",
  success: { description: "Permanently deleted brand profile.", schema: BrandProfile },
});

export const restoreBrandProfile = defineMutation({
  ...profileStateChange,
  method: "post",
  path: "/brand-profiles/{profile_id}/restore",
  operationId: "restoreBrandProfile",
  summary: "Restore a soft-deleted brand profile",
  description:
    "Restores a soft-deleted Brand Profile inside its retention window.\nDisconnected Channels stay disconnected and cancelled Distributions\nstay cancelled; only the profile and its retained data return.\nRequires the workspace admin role.\n",
  success: { description: "Restored active brand profile.", schema: BrandProfile },
});

export const brandProfileRoutes: RouteFamily = {
  tag: "Brand Profiles",
  prefix: "/brand-profiles",
  pathParameters: { profile_id: "ProfileId" },
  operations: [
    listBrandProfiles,
    createBrandProfile,
    listDeletedBrandProfiles,
    getBrandProfile,
    updateBrandProfile,
    deleteBrandProfile,
    restoreBrandProfile,
  ],
};
