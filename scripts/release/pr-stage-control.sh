#!/usr/bin/env bash
set -euo pipefail

enabled=0
action=""
number=""
reviewed_sha=""

protection_active() {
  local body branch_body error policy reviewer_count reviewer_rule_count
  error="$(mktemp)"
  if ! body="$(gh api "repos/${GITHUB_REPOSITORY}/environments/pull-request" 2>"$error")"; then
    if grep -q 'HTTP 404' "$error"; then
      rm -f "$error"
      return 2
    fi
    echo "GitHub environment protection lookup failed" >&2
    cat "$error" >&2
    rm -f "$error"
    return 1
  fi
  rm -f "$error"
  reviewer_rule_count="$(jq -e '[.protection_rules[] | select(.type == "required_reviewers")] | length' <<<"$body")" || {
    echo "GitHub environment protection response was malformed" >&2
    return 1
  }
  if [ "$reviewer_rule_count" = "0" ]; then return 2; fi
  [ "$reviewer_rule_count" = "1" ] || {
    echo "The pull-request environment has ambiguous required-reviewer rules" >&2
    return 1
  }
  reviewer_count="$(jq -e '[.protection_rules[] | select(.type == "required_reviewers")][0].reviewers // [] | length' <<<"$body")" || {
    echo "GitHub environment reviewer response was malformed" >&2
    return 1
  }
  [ "$reviewer_count" != "0" ] || {
    echo "The pull-request environment required-reviewer rule is empty" >&2
    return 1
  }
  jq -e '[.protection_rules[] | select(.type == "required_reviewers")][0].prevent_self_review == true' <<<"$body" >/dev/null || {
    echo "The pull-request environment does not prevent deployment self-review" >&2
    return 1
  }
  policy="$(jq -er 'if .deployment_branch_policy == null then "missing" elif .deployment_branch_policy.protected_branches == true and .deployment_branch_policy.custom_branch_policies == false then "protected" elif .deployment_branch_policy.protected_branches == false and .deployment_branch_policy.custom_branch_policies == true then "custom" else "invalid" end' <<<"$body")" || {
    echo "GitHub environment deployment branch policy response was malformed" >&2
    return 1
  }
  case "$policy" in
    custom) ;;
    protected)
      echo 'The pull-request environment must use a custom deployment branch policy exactly matching "master"; protected-branches mode is not sufficient' >&2
      return 1
      ;;
    *)
      echo "The pull-request environment has no valid deployment branch restriction" >&2
      return 1
      ;;
  esac
  error="$(mktemp)"
  if ! branch_body="$(gh api "repos/${GITHUB_REPOSITORY}/environments/pull-request/deployment-branch-policies?per_page=100" 2>"$error")"; then
    echo "GitHub deployment branch policy lookup failed" >&2
    cat "$error" >&2
    rm -f "$error"
    return 1
  fi
  rm -f "$error"
  jq -e '.total_count == 1 and ([.branch_policies[] | select(.type == "branch") | .name] == ["master"])' <<<"$branch_body" >/dev/null || {
    echo 'The pull-request environment custom deployment branches must be exactly "master"' >&2
    return 1
  }
}

require_default_branch() {
  local default_branch
  default_branch="$(gh api "repos/${GITHUB_REPOSITORY}" --jq '.default_branch')"
  [ "${GITHUB_REF_NAME:-}" = "$default_branch" ] || { echo "PR stage control must run from the trusted default branch" >&2; exit 1; }
}

if [ "${EVENT_NAME:-}" = "workflow_dispatch" ]; then
  action="${INPUT_ACTION:-}"
  number="${INPUT_NUMBER:-}"
  [[ "$number" =~ ^[1-9][0-9]*$ ]] || { echo "pull_request_number must be a positive integer" >&2; exit 1; }
  [ "$action" = "deploy" ] || [ "$action" = "destroy" ] || { echo "action must be deploy or destroy" >&2; exit 1; }
  require_default_branch
  IFS=$'\t' read -r head_repo head_sha state label_count <<< "$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${number}" --jq '[.head.repo.full_name, .head.sha, .state, ([.labels[].name | select(. == "alchemy-pr-stage")] | length)] | @tsv')"
  [ "$head_repo" = "$GITHUB_REPOSITORY" ] || { echo "PR stage requires a same-repository pull request" >&2; exit 1; }
  if [ "$action" = "deploy" ]; then
    [[ "${INPUT_HEAD_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || { echo "head_sha must be a 40-character lowercase commit SHA for deploy" >&2; exit 1; }
    [ "$state" = "open" ] || { echo "PR stage deploy requires an open pull request" >&2; exit 1; }
    [ "$head_sha" = "${INPUT_HEAD_SHA:-}" ] || { echo "head_sha does not match the current pull request head" >&2; exit 1; }
    [ "$label_count" = "1" ] || { echo "PR stage deploy requires the alchemy-pr-stage label" >&2; exit 1; }
    reviewed_sha="${INPUT_HEAD_SHA:-}"
  fi
  if ! protection_active; then
    echo "The pull-request environment lacks complete reviewer, self-review, and branch protection" >&2
    exit 1
  fi
  enabled=1
elif [ "${EVENT_NAME:-}" = "pull_request_target" ]; then
  require_default_branch
  action="destroy"
  number="${EVENT_NUMBER:-}"
  [[ "$number" =~ ^[1-9][0-9]*$ ]] || { echo "pull request number must be a positive integer" >&2; exit 1; }
  if [ "${EVENT_ACTION:-}" = "closed" ] || { [ "${EVENT_ACTION:-}" = "unlabeled" ] && [ "${EVENT_LABEL:-}" = "alchemy-pr-stage" ]; }; then
    head_repo="$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${number}" --jq '.head.repo.full_name')"
    if [ "$head_repo" = "$GITHUB_REPOSITORY" ]; then
      protection_status=0
      protection_active || protection_status=$?
      case "$protection_status" in
        0)
          enabled=1
          ;;
        2)
          echo "Pull-request stage teardown is not configured; skipping."
          ;;
        *)
          exit "$protection_status"
          ;;
      esac
    else
      echo "Fork pull request teardown is not owned by this repository; skipping."
    fi
  else
    echo "This label removal does not own a pull request stage; skipping."
  fi
else
  echo "Unsupported pull request stage control event" >&2
  exit 1
fi

{
  echo "action=$action"
  echo "enabled=$enabled"
  echo "number=$number"
  echo "reviewed_sha=$reviewed_sha"
  echo "stage=pr-$number"
} >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}"
