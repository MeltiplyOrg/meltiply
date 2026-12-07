# Alchemy infrastructure foundation

Meltiply's managed Cloudflare infrastructure is moving to Alchemy. The root
[`alchemy.run.ts`](../alchemy.run.ts) entrypoint owns one `meltiply` stack and
the helpers in [`infra/alchemy`](../infra/alchemy/) own stage validation and the
empty foundation that later layers attach resources to.

## Pinned toolchain

Alchemy packages are pinned to the exact same version in every manifest:
`2.0.0-beta.88`. Effect is pinned to `4.2.0`; do not use `4.2.1` until it has
cleared the repository's dependency cooldown. Never write `^`, `~`, `latest`,
or `catalog:` for `alchemy` or `@alchemy.run/*`: `bun run lint` rejects ranges
and divergent Alchemy versions.

## Stage names

Use `--stage` or `ALCHEMY_STAGE` with exactly one of these forms:

- `staging`
- `production`
- `dev_<user>` for a lowercase local user, such as `dev_openbot`
- `pr-<n>` for a positive pull request number, such as `pr-215`

Stage names use lowercase letters, digits, `-`, and `_`. A development user
has 1 to 32 characters and starts and ends with a lowercase letter or digit.
Uppercase names, `preview`, `dev` without a user suffix, `pr-0`, and zero-padded
pull request numbers are invalid. The stack validates the resolved stage before planning,
so a mistyped stage fails before any Cloudflare resource is considered.

## State store and secrets

The production configuration uses `Cloudflare.state()`: Alchemy's Cloudflare
Worker state store backed by a Durable Object, with state encrypted at rest and
its bearer token and encryption key kept in the Cloudflare Secrets Store.
Local `.alchemy/` files are runtime caches, logs, local emulator state, and
cached credentials; the directory is git-ignored and must never be committed.

Tests and offline harnesses must use `inMemoryState()`. Do not use plaintext
`localState()` for any real credential or resource secret. In CI, set `CI=true` and provide both `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`; Alchemy then authenticates the Cloudflare-backed state
store without relying on an interactive sign-in or a persisted local credential
cache.

## Offline verification

The Layer 1 stack intentionally declares no cloud resources. These checks run
without Cloudflare credentials:

```sh
bun run alchemy:type-check
bun run test:alchemy
bun x alchemy --help
```

`bun run test:alchemy` exercises the empty foundation through Alchemy's test
harness with `inMemoryState()` and validates the stage contract.

## Deferred live Cloudflare verification

Run these commands only when a live Cloudflare API token is available. They
are verification commands, not part of offline CI, and their results must not
be reported until they have actually run:

```sh
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account-id> CI=true bun x alchemy state bootstrap --backend cloudflare --profile default
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account-id> CI=true bun x alchemy plan --stage "dev_${USER}" --detailed
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account-id> CI=true bun x alchemy deploy --stage "dev_${USER}" --yes
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account-id> CI=true bun x alchemy destroy --stage "dev_${USER}" --yes
```

Use a development stage first. `dev_${USER}` is valid only when `$USER` is
already lowercase and matches the development stage contract; otherwise pass an
explicit lowercase stage such as `dev_openbot`. Adoption and protected staging
or production cutovers are later milestone layers and are outside Layer 1.
