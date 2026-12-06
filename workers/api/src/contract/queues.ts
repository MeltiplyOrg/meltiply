import { isUuid } from "@meltiply/domain";
import { z } from "zod";

import { limitQuery } from "./fields";
import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";
import { Post } from "./post-schemas";
import { postParams } from "./posts";
import { providerOptionSchemas } from "./provider-options";

const timezoneOffsetPattern = /^[+-]/;
const brandProfileRule = "brand_profile_id must be a valid UUID.";

const QueueSlot = z
  .strictObject({
    weekday: z.int().min(0).max(6).meta({ description: "Sunday is 0." }),
    time: z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/),
  })
  .meta({ id: "QueueSlot" });

const queueName = z.string().trim().min(1).max(100);

const queueTimezone = z
  .string()
  .min(1)
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return !timezoneOffsetPattern.test(value);
    } catch {
      return false;
    }
  }, "Use a supported IANA timezone");

const queueSlots = z
  .array(QueueSlot)
  .min(1)
  .max(168)
  .refine(
    (slots) => new Set(slots.map((slot) => `${slot.weekday}/${slot.time}`)).size === slots.length,
    "Slots must be unique",
  )
  .meta({ uniqueItems: true });

export const CreateQueueRequest = z
  .strictObject({
    brand_profile_id: z.uuid(),
    name: queueName,
    timezone: queueTimezone.meta({ description: "Supported IANA timezone identifier." }),
    slots: queueSlots,
  })
  .meta({ id: "CreateQueueRequest" });

export const UpdateQueueRequest = z
  .strictObject({
    brand_profile_id: z.uuid(),
    name: queueName.optional(),
    timezone: queueTimezone.optional(),
    slots: queueSlots.optional(),
  })
  .meta({ id: "UpdateQueueRequest" });

export const DeleteQueueRequest = z
  .strictObject({
    brand_profile_id: z
      .uuid()
      .meta({ description: "Selected Brand Profile; must own the addressed Queue." }),
  })
  .meta({ id: "DeleteQueueRequest" });

export const RemovePostFromQueueRequest = z
  .strictObject({
    brand_profile_id: z
      .uuid()
      .meta({ description: "Selected Brand Profile; must own the addressed Queue and Post." }),
  })
  .meta({ id: "RemovePostFromQueueRequest" });

export type QueueConfiguration = z.output<typeof CreateQueueRequest>;

const PublishingQueue = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    brand_profile_id: z.string().meta({ format: "uuid" }),
    name: z.string().min(1).max(100),
    timezone: z.string().min(1).max(100),
    slots: z.array(QueueSlot).min(1).max(168).meta({ uniqueItems: true }),
    created_at: z.string().meta({ format: "date-time" }),
    updated_at: z.string().meta({ format: "date-time" }),
  })
  .meta({ id: "PublishingQueue" });

const QueueListResponse = z
  .strictObject({
    items: z.array(PublishingQueue),
    next_cursor: z.string().nullable().meta({ format: "uuid" }),
  })
  .meta({ id: "QueueListResponse" });

const queueId = z
  .string()
  .refine(isUuid, "queue_id must be a valid UUID.")
  .meta({ format: "uuid" });

const queueParams = z.object({ queue_id: queueId });
const queuePostParams = z.object({ queue_id: queueId, post_id: postParams.shape.post_id });

const queuesQuery = z.object({
  brand_profile_id: z
    .string({ error: brandProfileRule })
    .refine(isUuid, brandProfileRule)
    .meta({ format: "uuid" }),
  limit: limitQuery,
  cursor: z
    .string()
    .refine(isUuid, "cursor must be a valid UUID.")
    .meta({ format: "uuid" })
    .optional(),
});

export const listQueues = defineQuery({
  method: "get",
  path: "/queues",
  operationId: "listQueues",
  summary: "List active publishing Queues in a Brand Profile",
  params: noInput,
  query: queuesQuery,
  queryComponents: { limit: "Limit" },
  blankQuery: ["cursor"],
  status: 200,
  success: { description: "Queues in stable identity order.", schema: QueueListResponse },
  errors: [400, 401, 404],
});

export const createQueue = defineMutation({
  method: "post",
  path: "/queues",
  operationId: "createQueue",
  summary: "Create a recurring publishing Queue as a Workspace Admin",
  params: noInput,
  body: CreateQueueRequest,
  unprocessableBody: {},
  status: 201,
  success: { description: "Queue created.", schema: PublishingQueue },
  errors: [400, 401, 403, 404, 409, 422],
});

export const getQueue = defineQuery({
  method: "get",
  path: "/queues/{queue_id}",
  operationId: "getQueue",
  summary: "Inspect an active publishing Queue",
  params: queueParams,
  query: noInput,
  status: 200,
  success: {
    description: "Queue configuration; list its Posts with the queue_id Post filter.",
    schema: PublishingQueue,
  },
  errors: [401, 404],
});

export const updateQueue = defineMutation({
  method: "patch",
  path: "/queues/{queue_id}",
  operationId: "updateQueue",
  summary: "Edit a Queue without moving existing reservations",
  params: queueParams,
  body: UpdateQueueRequest,
  unprocessableBody: {},
  status: 200,
  success: {
    description: "Updated configuration; only new allocations use the changed slots.",
    schema: PublishingQueue,
  },
  errors: [400, 401, 403, 404, 409, 422],
});

export const deleteQueue = defineMutation({
  method: "delete",
  path: "/queues/{queue_id}",
  operationId: "deleteQueue",
  summary: "Retire a Queue after all reservations reach terminal outcomes",
  params: queueParams,
  body: DeleteQueueRequest,
  unprocessableBody: {},
  status: 204,
  success: {
    description: "Queue retired; historical membership remains readable on Posts.",
    schema: noInput,
  },
  errors: [400, 401, 403, 404, 409],
});

export const removePostFromQueue = defineMutation({
  method: "delete",
  path: "/queues/{queue_id}/posts/{post_id}",
  operationId: "removePostFromQueue",
  summary: "Cancel editable pending outcomes and release a Queue reservation",
  description:
    "Requires Editor or Admin. Refuses in-flight, published, failed, or\nreconciliation-bound work. Does not move other reservations or delete\nPost content, Assets, targets, or Provider settings.\n",
  params: queuePostParams,
  body: RemovePostFromQueueRequest,
  unprocessableBody: { message: "Supply only the owning brand_profile_id." },
  status: 200,
  success: {
    description: "Post with cancelled pending outcomes and no active Queue membership.",
    schema: Post,
  },
  errors: [400, 401, 403, 404, 409],
});

export const queueRoutes: RouteFamily = {
  tag: "Queues",
  prefix: "/queues",
  pathParameters: { post_id: "PostId" },
  externalSchemas: providerOptionSchemas,
  inlinePathParameters: ["queue_id"],
  workspaceFirst: true,
  operations: [listQueues, createQueue, getQueue, updateQueue, deleteQueue, removePostFromQueue],
};
