import { expect, test } from "bun:test";
import * as Redacted from "effect/Redacted";

import {
  assertRoleUrlsDistinct,
  hyperdriveName,
  parsePostgresOrigin,
  roleVerificationEnvironment,
} from "./hyperdrive";
import { parseStageName } from "./stages";

const url = (user: string) =>
  Redacted.make(`postgres://${user}:test-secret-password@db.example.com:5432/meltiply`);

test("Hyperdrive names match the bootstrap conventions", () => {
  expect(hyperdriveName("authenticated", parseStageName("staging"))).toBe(
    "meltiply-authenticated-staging",
  );
  expect(hyperdriveName("system", parseStageName("production"))).toBe("meltiply-system-production");
  expect(hyperdriveName("system", parseStageName("dev_openbot"))).toBe(
    "meltiply-system-dev_openbot",
  );
});

test("database role URL validation accepts distinct exact roles", () => {
  expect(assertRoleUrlsDistinct(url("meltiply_rls"), url("meltiply_system"))).toEqual({
    status: "verified",
  });
});

test("database role URL validation rejects duplicate or wrong roles without leaking secrets", () => {
  const cases: Array<[Redacted.Redacted<string>, Redacted.Redacted<string>]> = [
    [url("meltiply_rls"), url("meltiply_rls")],
    [url("postgres"), url("meltiply_system")],
    [url("meltiply_rls"), url("admin")],
  ];
  for (const pair of cases) {
    expect(() => assertRoleUrlsDistinct(pair[0], pair[1])).toThrowError(
      /roles|meltiply_rls|meltiply_system/,
    );
    let thrown: unknown;
    try {
      assertRoleUrlsDistinct(pair[0], pair[1]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(TypeError);
    expect(String(thrown)).not.toContain("test-secret-password");
  }
});

test("PostgreSQL origin parsing keeps passwords redacted and hides them in errors", () => {
  const origin = parsePostgresOrigin(url("meltiply_rls"), "MELTIPLY_AUTHENTICATED_DATABASE_URL");
  expect(origin.user).toBe("meltiply_rls");
  expect(origin.host).toBe("db.example.com");
  expect(origin.port).toBe(5432);
  expect(JSON.stringify(origin)).not.toContain("test-secret-password");
  expect(() =>
    parsePostgresOrigin(
      Redacted.make("https://meltiply_rls:test-secret-password@db.example.com/meltiply"),
      "MELTIPLY_AUTHENTICATED_DATABASE_URL",
    ),
  ).toThrowError(/postgres|postgresql/);
});

test("role verification targets deployed origins and dev mode targets local origins", () => {
  const urls = {
    authenticatedUrl: url("meltiply_rls"),
    systemUrl: url("meltiply_system"),
    devAuthenticatedUrl: Redacted.make("postgres://meltiply_rls:local@127.0.0.1:5432/meltiply"),
    devSystemUrl: Redacted.make("postgres://meltiply_system:local@127.0.0.1:5432/meltiply"),
  };
  expect(roleVerificationEnvironment(urls, false).MELTIPLY_AUTHENTICATED_DATABASE_URL).toContain(
    "db.example.com",
  );
  expect(roleVerificationEnvironment(urls, true).MELTIPLY_AUTHENTICATED_DATABASE_URL).toContain(
    "127.0.0.1",
  );
});
