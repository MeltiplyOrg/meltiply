import { expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { inMemoryState } from "alchemy";
import * as Effect from "effect/Effect";

import { defaultMeltiplyStackConfig, makeMeltiplyStack } from "./stack";

process.env.MELTIPLY_AUTHENTICATED_DATABASE_URL =
  "postgres://meltiply_rls:test-secret-password@db.example.com:5432/meltiply";
process.env.MELTIPLY_SYSTEM_DATABASE_URL =
  "postgres://meltiply_system:test-secret-password@db.example.com:5432/meltiply";

const { test, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: inMemoryState(),
  dev: true,
  sidecar: false,
  stage: "dev_openbot",
});

test(
  "deploys assets and Hyperdrive resources against in-memory state",
  Effect.gen(function* () {
    const output = yield* deploy(
      makeMeltiplyStack(inMemoryState(), defaultMeltiplyStackConfig, () => Effect.void),
      {
        stage: "dev_openbot",
      },
    );
    expect(output.stage).toBe("dev_openbot");
    expect(output.hyperdrive.authenticated.caching.disabled).toBe(true);
    expect(output.hyperdrive.system.caching.disabled).toBe(true);
    expect(output.hyperdrive.authenticated.originConnectionLimit).toBe(20);
    expect(output.hyperdrive.system.originConnectionLimit).toBe(20);
    expect(output.hyperdrive.authenticated.dev?.host).toBe("127.0.0.1");
    expect(output.hyperdrive.system.dev?.host).toBe("127.0.0.1");
    expect(output.hyperdrive.authenticated.dev?.sslmode).toBe("disable");
    expect(JSON.stringify(output)).not.toContain("test-secret-password");
  }),
);

test(
  "in-memory dev deploy destroys cleanly and staging destroy exercises retained assets",
  Effect.gen(function* () {
    const verify = () => Effect.void;
    const devStack = makeMeltiplyStack(inMemoryState(), defaultMeltiplyStackConfig, verify);
    yield* deploy(devStack, { stage: "dev_openbot" });
    yield* destroy(devStack, { stage: "dev_openbot" });

    const stagingStack = makeMeltiplyStack(inMemoryState(), defaultMeltiplyStackConfig, verify);
    yield* deploy(stagingStack, { stage: "staging" });
    yield* destroy(stagingStack, { stage: "staging" });
  }),
);
