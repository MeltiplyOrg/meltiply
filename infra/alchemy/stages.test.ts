import { expect, test } from "bun:test";

import { assertValidStageName, parseStageName } from "./stages";

test("accepts protected stages", () => {
  expect(parseStageName("staging")).toEqual({ stage: "staging", kind: "staging" });
  expect(parseStageName("production")).toEqual({ stage: "production", kind: "production" });
});

test("accepts development stages for lowercase users", () => {
  expect(parseStageName("dev_openbot")).toEqual({
    stage: "dev_openbot",
    kind: "development",
    owner: "openbot",
  });
  expect(parseStageName("dev_meltiply-dev_01")).toEqual({
    stage: "dev_meltiply-dev_01",
    kind: "development",
    owner: "meltiply-dev_01",
  });
  expect(parseStageName(`dev_${"a".repeat(32)}`)).toEqual({
    stage: `dev_${"a".repeat(32)}`,
    kind: "development",
    owner: "a".repeat(32),
  });
});

test("accepts positive pull request stages", () => {
  expect(parseStageName("pr-215")).toEqual({
    stage: "pr-215",
    kind: "pull-request",
    pullRequest: 215,
  });
});

test("rejects invalid stages with the contract in the error", () => {
  for (const stage of [
    "",
    "dev",
    "dev_",
    "preview",
    "pr-0",
    "pr-01",
    "pr-",
    "pr-9007199254740992",
    "pr-9007199254740993",
    "Dev_openbot",
    "dev_-openbot",
    "dev_openbot-",
    `dev_${"a".repeat(33)}`,
    "dev_openbot space",
    "staging/prod",
  ]) {
    expect(() => assertValidStageName(stage)).toThrow(/use staging, production, dev_/u);
  }
});
