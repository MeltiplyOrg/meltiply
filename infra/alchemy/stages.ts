const alchemyStageNamePattern = /^[a-z0-9][-_a-z0-9]*$/;

const developmentStagePattern = /^dev_[a-z0-9](?:[a-z0-9_-]{0,30}[a-z0-9])?$/;
const pullRequestStagePattern = /^pr-([1-9][0-9]*)$/;

export type MeltiplyStage = "staging" | "production" | `dev_${string}` | `pr-${number}`;

export type ParsedStage =
  | { readonly stage: "staging"; readonly kind: "staging" }
  | { readonly stage: "production"; readonly kind: "production" }
  | { readonly stage: `dev_${string}`; readonly kind: "development"; readonly owner: string }
  | {
      readonly stage: `pr-${number}`;
      readonly kind: "pull-request";
      readonly pullRequest: number;
    };

const stageContract = "staging, production, dev_<lowercase-user>, or pr-<positive-integer>";

const invalidStageName = (stage: string) =>
  new TypeError(
    `Invalid Alchemy stage ${JSON.stringify(stage)}; use ${stageContract} with lowercase letters, digits, '-' and '_'`,
  );

function isDevelopmentStage(stage: string): stage is `dev_${string}` {
  return developmentStagePattern.test(stage);
}

function isPullRequestStage(stage: string): stage is `pr-${number}` {
  return pullRequestStagePattern.test(stage);
}

export function parseStageName(stage: string): ParsedStage {
  if (!alchemyStageNamePattern.test(stage)) throw invalidStageName(stage);
  if (stage === "staging") return { stage, kind: "staging" };
  if (stage === "production") return { stage, kind: "production" };
  if (isDevelopmentStage(stage)) {
    return { stage, kind: "development", owner: stage.slice(4) };
  }
  const pullRequest = pullRequestStagePattern.exec(stage);
  if (isPullRequestStage(stage) && pullRequest) {
    const pullRequestNumber = Number(pullRequest[1]);
    if (!Number.isSafeInteger(pullRequestNumber)) throw invalidStageName(stage);
    return {
      stage,
      kind: "pull-request",
      pullRequest: pullRequestNumber,
    };
  }
  throw invalidStageName(stage);
}

export function assertValidStageName(stage: string): asserts stage is MeltiplyStage {
  parseStageName(stage);
}
