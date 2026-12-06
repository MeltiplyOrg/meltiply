import type { components } from "@meltiply/contracts/schema";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { CoreApiError } from "../src/api-errors";
import type { CoreApiService } from "../src/core-types";
import { fakeCoreService } from "../test-support/fakes";
import {
  brandProfileId,
  commentId,
  distributionId,
  envelope,
  inboundTrace,
  noKey,
  recorderOf,
  send,
  traceIdOf,
  unexpected,
  unknownField,
} from "../test-support/http";

type Schemas = components["schemas"];

const recording = recorderOf<CoreApiService>();

const comment: Schemas["InboxComment"] = {
  author_avatar: null,
  author_name: "Ada",
  body: "Great post",
  brand_profile_id: brandProfileId,
  commented_at: "2026-01-01T00:00:00.000Z",
  distribution_id: distributionId,
  failure: null,
  id: commentId,
  platform: "threads",
  platform_comment_id: "c-1",
  post_id: "00000000-0000-4000-8000-000000000501",
  reply_status: "not_replied",
  reply_text: null,
  synced_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};
const page: Schemas["InboxResponse"] = {
  comments: [comment],
  has_more: false,
  limit: 20,
  offset: 0,
};

const badRequest = (message: string) => envelope("invalid_request", message);
const invalid = (message: string) => envelope("validation_error", message);
const replyPath = `/api/v1/inbox/${commentId}/reply`;
const replyRule = "Reply text must contain between 1 and 5,000 characters.";

function inboxService(inbox: CoreApiService["inbox"] = unexpected) {
  return { coreService: fakeCoreService({ inbox }) };
}

function replyService(replyToComment: CoreApiService["replyToComment"] = unexpected) {
  return { coreService: fakeCoreService({ replyToComment }) };
}

describe("Inbox HTTP contract", () => {
  describe("listInboxComments", () => {
    it("defaults to twenty comments from offset zero and no filters", async () => {
      const inbox = recording("inbox", () => Effect.succeed(page));
      const response = await send({ dependencies: inboxService(inbox), path: "/api/v1/inbox" });
      expect([response.status, JSON.parse(response.text)]).toEqual([200, page]);
      expect(inbox.calls[0]?.[2]).toEqual({ limit: 20, offset: 0, unreplied: undefined });
    });

    it("forwards every filter and the pagination", async () => {
      const inbox = recording("inbox", () => Effect.succeed(page));
      await send({
        dependencies: inboxService(inbox),
        path: `/api/v1/inbox?limit=100&offset=1000000&unreplied=true&platform=youtube&reply_status=failed&distribution_id=${distributionId}&brand_profile_id=${brandProfileId}`,
      });
      expect(inbox.calls[0]?.[2]).toEqual({
        brandProfileId,
        distributionId,
        limit: 100,
        offset: 1_000_000,
        platform: "youtube",
        replyStatus: "failed",
        unreplied: true,
      });
    });

    it.each([
      ["true", true],
      ["false", false],
      ["", undefined],
    ])("reads unreplied=%s as %s", async (value, expected) => {
      const inbox = recording("inbox", () => Effect.succeed(page));
      await send({ dependencies: inboxService(inbox), path: `/api/v1/inbox?unreplied=${value}` });
      expect(inbox.calls[0]?.[2]?.unreplied).toBe(expected);
    });

    it("treats empty filters as absent and ignores unknown parameters", async () => {
      const inbox = recording("inbox", () => Effect.succeed(page));
      await send({
        dependencies: inboxService(inbox),
        path: "/api/v1/inbox?platform=&distribution_id=&reply_status=&brand_profile_id=&limit=&offset=&extra=1",
      });
      expect(inbox.calls[0]?.[2]).toEqual({ limit: 20, offset: 0, unreplied: undefined });
    });

    it.each([
      ["a reply status outside the enum", "reply_status=nope", "reply_status is invalid."],
      [
        "an inherited property name as the reply status",
        "reply_status=toString",
        "reply_status is invalid.",
      ],
      [
        "a malformed distribution id",
        "distribution_id=nope",
        "distribution_id must be a valid UUID.",
      ],
      [
        "a malformed brand profile id",
        "brand_profile_id=nope",
        "brand_profile_id must be a valid UUID.",
      ],
      ["an unsupported platform", "platform=myspace", "The platform is not supported."],
      ["a limit of zero", "limit=0", "limit must be between 1 and 100."],
      ["a limit above one hundred", "limit=101", "limit must be between 1 and 100."],
      ["a non-integer limit", "limit=x", "limit must be an integer."],
      ["an offset above one million", "offset=1000001", "offset must be between 0 and 1000000."],
      ["a negative offset", "offset=-1", "offset must be an integer."],
      ["a non-boolean unreplied flag", "unreplied=yes", "unreplied must be true or false."],
      ["a capitalised unreplied flag", "unreplied=TRUE", "unreplied must be true or false."],
    ])("rejects %s", async (_example, query, message) => {
      const response = await send({ dependencies: inboxService(), path: `/api/v1/inbox?${query}` });
      expect([response.status, response.text]).toEqual([400, badRequest(message)]);
    });

    it("reports the first failing filter in the legacy order", async () => {
      const response = await send({
        dependencies: inboxService(),
        path: "/api/v1/inbox?unreplied=x&offset=x&limit=x&platform=x&brand_profile_id=x&distribution_id=x&reply_status=x",
      });
      expect(response.text).toBe(badRequest("reply_status is invalid."));
      const later = await send({
        dependencies: inboxService(),
        path: "/api/v1/inbox?unreplied=x&offset=x&limit=x&platform=x&brand_profile_id=x",
      });
      expect(later.text).toBe(badRequest("brand_profile_id must be a valid UUID."));
      const last = await send({
        dependencies: inboxService(),
        path: "/api/v1/inbox?unreplied=x&offset=x&limit=x",
      });
      expect(last.text).toBe(badRequest("limit must be an integer."));
    });
  });

  describe("replyToComment", () => {
    const body = { brand_profile_id: brandProfileId, text: "Thanks!" };

    it("queues the trimmed reply with its key, request id, and trace id", async () => {
      const replyToComment = recording("replyToComment", () =>
        Effect.succeed({ replayed: false as const, value: comment }),
      );
      const response = await send({
        body: { ...body, text: "  Thanks!  " },
        dependencies: replyService(replyToComment),
        headers: { traceparent: inboundTrace },
        key: "reply-1",
        method: "POST",
        path: replyPath,
      });
      expect([response.status, JSON.parse(response.text)]).toEqual([202, comment]);
      expect(response.headers.get("Idempotency-Replayed")).toBeNull();
      const [, , id, profile, text, key, requestId, traceparent] = replyToComment.calls[0]!;
      expect([id, profile, text, key, requestId]).toEqual([
        commentId,
        brandProfileId,
        "Thanks!",
        "reply-1",
        "request-1",
      ]);
      expect(traceIdOf(traceparent)).toBe(traceIdOf(inboundTrace));
    });

    it("marks a replayed reply", async () => {
      const response = await send({
        body,
        dependencies: replyService(() => Effect.succeed({ replayed: true, value: comment })),
        method: "POST",
        path: replyPath,
      });
      expect([response.status, response.headers.get("Idempotency-Replayed")]).toEqual([
        202,
        "true",
      ]);
    });

    it.each([
      ["five thousand characters", "x".repeat(5_000), 202],
      ["five thousand characters around padding", ` ${"x".repeat(5_000)} `, 202],
      ["2,500 emoji (5,000 UTF-16 units)", "😀".repeat(2_500), 202],
      ["5,001 characters", "x".repeat(5_001), 400],
      ["2,501 emoji (5,002 UTF-16 units)", "😀".repeat(2_501), 400],
      ["only whitespace", " \n\t ", 400],
      ["an empty string", "", 400],
    ])("handles %s", async (_example, text, status) => {
      const response = await send({
        body: { ...body, text },
        dependencies: replyService(() => Effect.succeed({ replayed: false, value: comment })),
        method: "POST",
        path: replyPath,
      });
      expect([response.status, status === 400 ? response.text : ""]).toEqual([
        status,
        status === 400 ? invalid(replyRule) : "",
      ]);
    });

    it.each([
      ["a missing text", { brand_profile_id: brandProfileId }],
      ["a numeric text", { brand_profile_id: brandProfileId, text: 5 }],
      ["a null text", { brand_profile_id: brandProfileId, text: null }],
    ])("rejects %s with the length message", async (_example, payload) => {
      const response = await send({
        body: payload,
        dependencies: replyService(),
        method: "POST",
        path: replyPath,
      });
      expect([response.status, response.text]).toEqual([400, invalid(replyRule)]);
    });

    it.each([
      ["an unknown field", { ...body, extra: 1 }, 400, invalid(unknownField)],
      [
        "a missing brand profile",
        { text: "x" },
        400,
        invalid("brand_profile_id must be a string."),
      ],
      [
        "a numeric brand profile",
        { brand_profile_id: 5, text: "x" },
        400,
        invalid("brand_profile_id must be a string."),
      ],
      [
        "a malformed brand profile",
        { brand_profile_id: "nope", text: "x" },
        400,
        badRequest("brand_profile_id must be a valid UUID."),
      ],
      [
        "a bad brand profile and bad text",
        { brand_profile_id: "nope", text: "" },
        400,
        badRequest("brand_profile_id must be a valid UUID."),
      ],
      [
        "an unknown field and a bad brand profile",
        { brand_profile_id: "nope", text: "x", extra: 1 },
        400,
        invalid(unknownField),
      ],
    ])("rejects %s", async (_example, payload, status, text) => {
      const response = await send({
        body: payload,
        dependencies: replyService(),
        method: "POST",
        path: replyPath,
      });
      expect([response.status, response.text]).toEqual([status, text]);
    });

    it.each([
      ["malformed JSON", "{"],
      ["a JSON null", "null"],
      ["a JSON number", "5"],
    ])("rejects %s", async (_example, payload) => {
      const response = await send({
        body: payload,
        dependencies: replyService(),
        method: "POST",
        path: replyPath,
      });
      expect([response.status, response.text]).toEqual([
        400,
        badRequest("The request body must be valid JSON."),
      ]);
    });

    it("checks the comment id before the body and the body before the key", async () => {
      const badId = await send({
        body: "{",
        dependencies: replyService(),
        method: "POST",
        path: "/api/v1/inbox/nope/reply",
      });
      const badBody = await send({
        body: { text: "x" },
        dependencies: replyService(),
        key: null,
        method: "POST",
        path: replyPath,
      });
      const noKeyResponse = await send({
        body,
        dependencies: replyService(),
        key: null,
        method: "POST",
        path: replyPath,
      });
      expect(badId.text).toBe(badRequest("comment_id must be a valid UUID."));
      expect(badBody.text).toBe(invalid("brand_profile_id must be a string."));
      expect([noKeyResponse.status, noKeyResponse.text]).toEqual([400, noKey]);
    });

    it.each([
      ["a foreign brand profile", new CoreApiError(403, "forbidden", "Not allowed.")],
      ["an unknown comment", new CoreApiError(404, "not_found", "The comment was not found.")],
      ["a reply already in flight", new CoreApiError(409, "reply_in_progress", "Busy.")],
      ["an unsupported platform", new CoreApiError(422, "reply_unsupported", "Unsupported.")],
    ])("passes %s through its error envelope", async (_example, failure) => {
      const response = await send({
        body,
        dependencies: replyService(() => Effect.fail(failure)),
        method: "POST",
        path: replyPath,
      });
      expect([response.status, response.text]).toEqual([
        failure.status,
        envelope(failure.code, failure.message),
      ]);
    });
  });
});
