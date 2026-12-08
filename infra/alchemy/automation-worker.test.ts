import { expect, test } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import type { ScratchStack } from "@alchemy.run/test/Bun";
import { inMemoryState } from "alchemy";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import {
  automationWorkerName,
  automationWorkerResource,
  defaultAutomationWorkerConfig,
  mediaProcessorName,
  replyWorkflowName,
  type AutomationWorkerConfig,
} from "./automation-worker";
import { cloudflareDnsNamePattern } from "./dns-stage";
import { hyperdriveConnectionResources, type HyperdriveUrls } from "./hyperdrive";
import { attachWorkerConsumers, queueResources } from "./queues";
import { defaultMeltiplyStackConfig, makeMeltiplyStack, meltiplyProviders } from "./stack";
import { parseStageName } from "./stages";
import { assetsBucketResource, defaultStorageConfig } from "./storage";

process.env.MELTIPLY_AUTHENTICATED_DATABASE_URL =
  "postgres://meltiply_rls:test-secret-password@db.example.com:5432/meltiply";
process.env.MELTIPLY_SYSTEM_DATABASE_URL =
  "postgres://meltiply_system:test-secret-password@db.example.com:5432/meltiply";

const stageName = "dev_openbot";
const harness = Test.make({
  providers: meltiplyProviders,
  state: inMemoryState(),
  dev: true,
  sidecar: false,
  stage: stageName,
});

const hyperdriveUrls = {
  authenticatedUrl: Redacted.make(
    "postgres://meltiply_rls:test-secret-password@db.example.com:5432/meltiply",
  ),
  systemUrl: Redacted.make(
    "postgres://meltiply_system:test-secret-password@db.example.com:5432/meltiply",
  ),
  devAuthenticatedUrl: Redacted.make("postgres://meltiply_rls:local@127.0.0.1:5432/meltiply"),
  devSystemUrl: Redacted.make("postgres://meltiply_system:local@127.0.0.1:5432/meltiply"),
} satisfies HyperdriveUrls;

const automationProgram = (config: AutomationWorkerConfig) =>
  Effect.orDie(
    Effect.gen(function* () {
      const stage = parseStageName(stageName);
      const assets = yield* assetsBucketResource(stage, defaultStorageConfig);
      const hyperdrive = yield* hyperdriveConnectionResources(stage, hyperdriveUrls);
      const queueTopology = yield* queueResources(stage);
      const worker = yield* automationWorkerResource(stage, {
        assets,
        hyperdrive,
        queues: queueTopology,
        config,
        dev: true,
      });
      return { assets, hyperdrive, queueTopology, worker };
    }),
  );

const externalTestConfig = {
  ...defaultAutomationWorkerConfig,
  localDevMode: "external" as const,
};

type TestPlanNode = {
  readonly action?: unknown;
  readonly downstream?: unknown;
};

type TestPlan = {
  readonly resources: Record<string, TestPlanNode>;
  readonly bindings: Record<string, unknown>;
  readonly cycleMembers: { readonly has: (value: string) => boolean };
};

// ScratchStack.plan exposes `any` in its error channel; this test-only adapter preserves the current test services.
const planForTest = (stack: ScratchStack, program: unknown) =>
  (
    stack as unknown as {
      readonly plan: (value: unknown) => Effect.Effect<TestPlan, never, never>;
    }
  ).plan(program);

const propsOf = (node: unknown) => {
  if (typeof node !== "object" || node === null || !("props" in node)) {
    throw new TypeError("expected an apply plan node with props");
  }
  return node.props as {
    name?: string;
    crons?: string[];
    limits?: { cpuMs?: number };
    dev?: { mode?: string };
    env?: Record<string, unknown>;
    [key: string]: unknown;
  };
};

const resourceFqn = (value: unknown) => (Output.isResourceExpr(value) ? value.src.FQN : undefined);

const wireBindingType = (node: unknown, name: string) => {
  if (typeof node !== "object" || node === null || !("bindings" in node)) return undefined;
  const bindings = (node as { bindings?: unknown }).bindings;
  if (!Array.isArray(bindings)) return undefined;
  const row = bindings.find(
    (binding) =>
      typeof binding === "object" &&
      binding !== null &&
      (binding as { sid?: unknown }).sid === name,
  );
  if (typeof row !== "object" || row === null || !("data" in row)) return undefined;
  const data = (row as { data?: unknown }).data;
  if (typeof data !== "object" || data === null || !("bindings" in data)) return undefined;
  const wireRows = (data as { bindings?: unknown }).bindings;
  if (!Array.isArray(wireRows)) return undefined;
  const wireRow = wireRows[0];
  return typeof wireRow === "object" && wireRow !== null && "type" in wireRow
    ? (wireRow as { type?: unknown }).type
    : undefined;
};

test("automation worker, media processor, and workflow names are DNS-safe and collision-free", () => {
  expect(automationWorkerName(parseStageName("staging"))).toBe("meltiply-automation");
  expect(automationWorkerName(parseStageName("production"))).toBe("meltiply-automation-production");
  expect(automationWorkerName(parseStageName("pr-123"))).toBe("meltiply-automation-pr-123");
  expect(mediaProcessorName(parseStageName("staging"))).toBe("meltiply-media-processor");
  expect(mediaProcessorName(parseStageName("production"))).toBe(
    "meltiply-media-processor-production",
  );
  expect(mediaProcessorName(parseStageName("pr-123"))).toBe("meltiply-media-processor-pr-123");
  expect(replyWorkflowName(parseStageName("staging"))).toBe("meltiply-reply-staging");
  expect(replyWorkflowName(parseStageName("production"))).toBe("meltiply-reply-production");
  expect(replyWorkflowName(parseStageName("pr-123"))).toBe("meltiply-reply-pr-123");

  const devOpenbot = parseStageName("dev_openbot");
  const devWorker = automationWorkerName(devOpenbot);
  const devContainer = mediaProcessorName(devOpenbot);
  const devWorkflow = replyWorkflowName(devOpenbot);
  expect(devWorker).toMatch(/^meltiply-automation-dev-openbot-[0-9a-f]{8}$/);
  expect(devContainer).toMatch(/^meltiply-media-processor-dev-openbot-[0-9a-f]{8}$/);
  expect(devWorkflow).toMatch(/^meltiply-reply-dev-openbot-[0-9a-f]{8}$/);

  const devUnderscore = parseStageName("dev_a_b");
  const devHyphen = parseStageName("dev_a-b");
  expect(automationWorkerName(devUnderscore)).not.toBe(automationWorkerName(devHyphen));
  expect(mediaProcessorName(devUnderscore)).not.toBe(mediaProcessorName(devHyphen));
  expect(replyWorkflowName(devUnderscore)).not.toBe(replyWorkflowName(devHyphen));

  const devLongOne = parseStageName("dev_aaaaaaaaaaaaaaaaaaaa_1");
  const devLongTwo = parseStageName("dev_aaaaaaaaaaaaaaaaaaaa_2");
  expect(automationWorkerName(devLongOne)).not.toBe(automationWorkerName(devLongTwo));
  expect(mediaProcessorName(devLongOne)).not.toBe(mediaProcessorName(devLongTwo));
  expect(replyWorkflowName(devLongOne)).not.toBe(replyWorkflowName(devLongTwo));

  for (const stage of [devOpenbot, devUnderscore, devHyphen, devLongOne, devLongTwo]) {
    for (const candidate of [
      automationWorkerName(stage),
      mediaProcessorName(stage),
      replyWorkflowName(stage),
    ]) {
      expect(candidate).toMatch(cloudflareDnsNamePattern);
      expect(candidate).not.toContain("_");
      expect(candidate.length).toBeLessThanOrEqual(63);
    }
  }
});

harness.test.provider(
  "automation worker plan carries exact bindings, crons, CPU limit, and redacted secrets",
  (stack) =>
    Effect.gen(function* () {
      const plan = yield* planForTest(stack, automationProgram(externalTestConfig));
      const automationNode = plan.resources["AutomationWorker"];
      expect(automationNode?.action).toBe("create");
      const props = propsOf(automationNode);
      const expectedStage = parseStageName(stageName);
      expect(props.name).toBe(automationWorkerName(expectedStage));
      expect(props.crons).toEqual(["0 * * * *", "0 0 * * *"]);
      expect(props.limits).toEqual({ cpuMs: 300000 });
      expect(props.dev).toEqual({ mode: "external" });
      const env = props.env;
      expect(env).toBeDefined();
      if (env === undefined) throw new TypeError("automation worker env is missing");

      expect(resourceFqn(env.ASSETS)).toBe("Assets");
      expect(resourceFqn(env.DB_SYSTEM)).toBe("DB_SYSTEM");
      expect(env.MAIL).toMatchObject({
        kind: "Cloudflare.Email.SendEmail",
        name: "MAIL",
        allowedSenderAddresses: ["noreply@staging.meltiply.com"],
      });
      expect(env.REPLY_WORKFLOW).toMatchObject({
        kind: "Cloudflare.Workflow",
        className: "ReplyWorkflow",
        workflowName: replyWorkflowName(expectedStage),
      });
      expect(env.MEDIA_PROCESSOR).toMatchObject({
        "~alchemy/Container/ClassName": "MediaProcessorContainer",
      });

      const queueBindings = {
        ANALYTICS_QUEUE: "AnalyticsQueue",
        ASSET_PROCESSING_QUEUE: "AssetProcessingQueue",
        CHANNEL_REVOCATION_QUEUE: "ChannelRevocationQueue",
        COMMENTS_QUEUE: "CommentsQueue",
        NOTIFICATIONS_QUEUE: "NotificationsQueue",
        FACEBOOK_PUBLISH_QUEUE: "PublishFacebookQueue",
        INSTAGRAM_PUBLISH_QUEUE: "PublishInstagramQueue",
        THREADS_PUBLISH_QUEUE: "PublishThreadsQueue",
        TIKTOK_PUBLISH_QUEUE: "PublishTiktokQueue",
        YOUTUBE_PUBLISH_QUEUE: "PublishYoutubeQueue",
        REPLIES_QUEUE: "RepliesQueue",
        TOKEN_REFRESH_QUEUE: "TokenRefreshQueue",
      } as const;
      for (const [binding, fqn] of Object.entries(queueBindings)) {
        expect(resourceFqn(env[binding])).toBe(fqn);
      }

      expect(env.ENVIRONMENT).toBe("dev_openbot");
      expect(env.DEPLOYMENT_CATEGORY).toBe("managed");
      expect(env.LOG_SAMPLE_RATE).toBe("0.1");
      expect(env.MAIL_FROM_ADDRESS).toBe("noreply@staging.meltiply.com");
      expect(env.MAIL_FROM_NAME).toBe("Meltiply");
      expect(env.R2_BUCKET_NAME).toBeDefined();
      expect(env.OBJECT_STORAGE_PROVIDER).toBeUndefined();
      for (const key of [
        "FACEBOOK_LIVE_ACCEPTED",
        "INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED",
        "INSTAGRAM_LIVE_ACCEPTED",
        "THREADS_ENGAGEMENT_LIVE_ACCEPTED",
        "THREADS_LIVE_ACCEPTED",
        "TIKTOK_LIVE_ACCEPTED",
        "YOUTUBE_LIVE_ACCEPTED",
      ]) {
        expect(env[key]).toBe("false");
      }
      for (const key of ["TOKEN_ENCRYPTION_KEY", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"]) {
        expect(Redacted.isRedacted(env[key])).toBe(true);
      }
      for (const key of [
        "FACEBOOK_CLIENT_SECRET",
        "INSTAGRAM_CLIENT_SECRET",
        "THREADS_CLIENT_SECRET",
        "TIKTOK_CLIENT_SECRET",
        "YOUTUBE_SHORTS_CLIENT_SECRET",
      ]) {
        expect(env[key]).toBeUndefined();
      }
      for (const key of ["TOKEN_ENCRYPTION_KEY", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"]) {
        expect(wireBindingType(automationNode, key)).toBe("secret_text");
      }
      expect(wireBindingType(automationNode, "ASSETS")).toBe("r2_bucket");
      expect(wireBindingType(automationNode, "DB_SYSTEM")).toBe("hyperdrive");
      expect(wireBindingType(automationNode, "MAIL")).toBe("send_email");
      expect(wireBindingType(automationNode, "REPLY_WORKFLOW")).toBe("workflow");
      expect(wireBindingType(automationNode, "MEDIA_PROCESSOR")).toBe("durable_object_namespace");
      expect(wireBindingType(automationNode, "ANALYTICS_QUEUE")).toBe("queue");

      const containerNode = plan.resources["MediaProcessorContainer"];
      expect(containerNode?.action).toBe("create");
      const containerProps = propsOf(containerNode);
      expect(containerProps).toMatchObject({
        name: mediaProcessorName(expectedStage),
        className: "MediaProcessorContainer",
        dockerfile: "Dockerfile",
        instanceType: "standard-3",
        maxInstances: 4,
        schedulingPolicy: "default",
      });
      expect(String(containerProps.context)).toEndWith("/workers/automation/processor");
    }),
  { timeout: 30_000 },
);

harness.test.provider(
  "accepted provider secrets and client ids are redacted or omitted exactly by acceptance",
  (stack) =>
    Effect.gen(function* () {
      const config = {
        ...externalTestConfig,
        providerAcceptance: {
          facebook: true,
          instagram: true,
          instagramEngagement: false,
          threads: true,
          threadsEngagement: true,
          tiktok: true,
          youtube: false,
        },
        providerClientIds: {
          facebook: "facebook-client",
          instagram: "instagram-client",
          threads: "threads-client",
          tiktok: "tiktok-client",
          youtubeShorts: "youtube-client",
        },
      } satisfies AutomationWorkerConfig;
      const plan = yield* planForTest(stack, automationProgram(config));
      const env = propsOf(plan.resources["AutomationWorker"]).env;
      if (env === undefined) throw new TypeError("automation worker env is missing");
      expect(env.FACEBOOK_CLIENT_ID).toBe("facebook-client");
      expect(env.INSTAGRAM_CLIENT_ID).toBe("instagram-client");
      expect(env.THREADS_CLIENT_ID).toBe("threads-client");
      expect(env.TIKTOK_CLIENT_KEY).toBe("tiktok-client");
      expect(env.YOUTUBE_SHORTS_CLIENT_ID).toBe("youtube-client");
      expect(Redacted.isRedacted(env.FACEBOOK_CLIENT_SECRET)).toBe(true);
      expect(Redacted.isRedacted(env.INSTAGRAM_CLIENT_SECRET)).toBe(true);
      expect(Redacted.isRedacted(env.THREADS_CLIENT_SECRET)).toBe(true);
      expect(Redacted.isRedacted(env.TIKTOK_CLIENT_SECRET)).toBe(true);
      expect(env.YOUTUBE_SHORTS_CLIENT_SECRET).toBeUndefined();
      const automationNode = plan.resources["AutomationWorker"];
      for (const key of [
        "FACEBOOK_CLIENT_SECRET",
        "INSTAGRAM_CLIENT_SECRET",
        "THREADS_CLIENT_SECRET",
        "TIKTOK_CLIENT_SECRET",
      ]) {
        expect(wireBindingType(automationNode, key)).toBe("secret_text");
      }
    }),
  { timeout: 30_000 },
);

harness.test.provider(
  "s3 mode omits ASSETS and binds S3 configuration with redacted credentials",
  (stack) =>
    Effect.gen(function* () {
      const config = {
        ...externalTestConfig,
        objectStorageProvider: "s3" as const,
        s3: {
          bucket: "meltiply-assets-s3",
          endpoint: "https://s3.example.com",
          forcePathStyle: true,
          region: "auto",
        },
      };
      const plan = yield* planForTest(stack, automationProgram(config));
      const env = propsOf(plan.resources["AutomationWorker"]).env;
      if (env === undefined) throw new TypeError("automation worker env is missing");
      expect(env.ASSETS).toBeUndefined();
      expect(env.OBJECT_STORAGE_PROVIDER).toBe("s3");
      expect(env.S3_BUCKET).toBe("meltiply-assets-s3");
      expect(env.S3_ENDPOINT).toBe("https://s3.example.com");
      expect(env.S3_FORCE_PATH_STYLE).toBe("true");
      expect(env.S3_REGION).toBe("auto");
      expect(Redacted.isRedacted(env.S3_ACCESS_KEY_ID)).toBe(true);
      expect(Redacted.isRedacted(env.S3_SECRET_ACCESS_KEY)).toBe(true);
      expect(env.R2_ACCESS_KEY_ID).toBeUndefined();
      expect(env.R2_SECRET_ACCESS_KEY).toBeUndefined();
    }),
  { timeout: 30_000 },
);

harness.test.provider(
  "worker consumers depend on the automation worker without a circular dependency",
  (stack) =>
    Effect.gen(function* () {
      const program = Effect.gen(function* () {
        const base = yield* automationProgram(externalTestConfig);
        const queues = yield* attachWorkerConsumers(base.queueTopology, base.worker.workerName);
        return { ...base, queues };
      });
      const plan = yield* planForTest(stack, program);
      for (const consumer of [
        "AnalyticsWorkerConsumer",
        "AssetProcessingWorkerConsumer",
        "ChannelRevocationWorkerConsumer",
        "CommentsWorkerConsumer",
        "NotificationsWorkerConsumer",
        "PublishFacebookWorkerConsumer",
        "PublishInstagramWorkerConsumer",
        "PublishThreadsWorkerConsumer",
        "PublishTiktokWorkerConsumer",
        "PublishYoutubeWorkerConsumer",
        "RepliesWorkerConsumer",
        "TokenRefreshWorkerConsumer",
      ]) {
        expect(plan.cycleMembers.has(consumer)).toBe(false);
      }
      const automationNode = plan.resources["AutomationWorker"];
      for (const consumer of [
        "AnalyticsWorkerConsumer",
        "AssetProcessingWorkerConsumer",
        "ChannelRevocationWorkerConsumer",
        "CommentsWorkerConsumer",
        "NotificationsWorkerConsumer",
        "PublishFacebookWorkerConsumer",
        "PublishInstagramWorkerConsumer",
        "PublishThreadsWorkerConsumer",
        "PublishTiktokWorkerConsumer",
        "PublishYoutubeWorkerConsumer",
        "RepliesWorkerConsumer",
        "TokenRefreshWorkerConsumer",
      ]) {
        expect(automationNode?.downstream).toContain(consumer);
      }
    }),
  { timeout: 30_000 },
);

harness.test.provider(
  "accepted providers fail plan construction when required client ids or base flags are missing",
  (stack) =>
    Effect.gen(function* () {
      const cases = [
        {
          label: "Facebook",
          acceptance: { facebook: true },
          clientIds: {},
        },
        {
          label: "Facebook",
          acceptance: { facebook: true },
          clientIds: { facebook: "   " },
        },
        {
          label: "Instagram",
          acceptance: { instagram: true },
          clientIds: {},
        },
        {
          label: "Threads",
          acceptance: { threads: true },
          clientIds: {},
        },
        {
          label: "TikTok",
          acceptance: { tiktok: true },
          clientIds: {},
        },
        {
          label: "YouTube",
          acceptance: { youtube: true },
          clientIds: {},
        },
      ] as const;

      for (const entry of cases) {
        const config = {
          ...externalTestConfig,
          providerAcceptance: {
            ...externalTestConfig.providerAcceptance,
            ...entry.acceptance,
          },
          providerClientIds: entry.clientIds,
        } satisfies AutomationWorkerConfig;
        const exit = yield* Effect.exit(planForTest(stack, automationProgram(config)));
        expect(exit._tag).toBe("Failure");
        if (exit._tag === "Failure") {
          expect(String(exit.cause)).toContain(
            `accepted ${entry.label} provider configuration is incomplete`,
          );
        }
      }

      const badEngagement = {
        ...externalTestConfig,
        providerAcceptance: {
          ...externalTestConfig.providerAcceptance,
          instagramEngagement: true,
        },
        providerClientIds: { instagram: "instagram-client" },
      } satisfies AutomationWorkerConfig;
      const engagementExit = yield* Effect.exit(
        planForTest(stack, automationProgram(badEngagement)),
      );
      expect(engagementExit._tag).toBe("Failure");
      if (engagementExit._tag === "Failure") {
        expect(String(engagementExit.cause)).toContain(
          "INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED requires INSTAGRAM_LIVE_ACCEPTED",
        );
      }
    }),
  { timeout: 30_000 },
);

harness.test(
  "deploys and destroys automation worker in memory without starting the container build",
  Effect.gen(function* () {
    const stack = makeMeltiplyStack(
      inMemoryState(),
      {
        ...defaultMeltiplyStackConfig,
        automation: externalTestConfig,
      },
      () => Effect.void,
    );
    const output = yield* harness.deploy(stack, { stage: stageName });
    try {
      expect(output.automationWorker.workerName).toBe(
        automationWorkerName(parseStageName(stageName)),
      );
      expect(output.automationWorker.workerName).toMatch(cloudflareDnsNamePattern);
      expect(output.automationWorker.crons).toEqual(["0 * * * *", "0 0 * * *"]);
      expect(output.automationWorker.url).toBeUndefined();
      expect(output.queues).toHaveLength(12);
    } finally {
      yield* harness.destroy(stack, { stage: stageName });
    }
  }),
  { timeout: 30_000 },
);
