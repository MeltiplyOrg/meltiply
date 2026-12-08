import { expect, test } from "bun:test";

import { assertDatabaseRoles } from "../../scripts/lib/database-roles.mjs";

const authenticatedUrl = "postgres://meltiply_rls:secret@db.example.com:5432/meltiply";
const systemUrl = "postgres://meltiply_system:secret@db.example.com:5432/meltiply";

const rowsFor = (user: string, options?: { bypassRls?: boolean; superuser?: boolean }) => [
  {
    rolname: "meltiply_system",
    rolbypassrls: options?.bypassRls ?? true,
    rolsuper: false,
    current_user: user,
    session_user: user,
  },
  {
    rolname: "meltiply_rls",
    rolbypassrls: false,
    rolsuper: options?.superuser ?? false,
    current_user: user,
    session_user: user,
  },
];

const clientFactory =
  (userByUrl: ReadonlyMap<string, string>, rows = rowsFor) =>
  (connectionString: string) => {
    const user = userByUrl.get(connectionString) ?? "missing";
    return Promise.resolve({
      connect: () => Promise.resolve(),
      query: () => Promise.resolve({ rows: rows(user) }),
      end: () => Promise.resolve(),
    });
  };

const rejectionMessage = async (promise: Promise<unknown>) => {
  let message: string | undefined;
  try {
    await promise;
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  return message;
};

test("database role verification accepts distinct least-privilege roles", async () => {
  const result = await assertDatabaseRoles({
    environment: {
      MELTIPLY_AUTHENTICATED_DATABASE_URL: authenticatedUrl,
      MELTIPLY_SYSTEM_DATABASE_URL: systemUrl,
    },
    clientFactory: clientFactory(
      new Map([
        [authenticatedUrl, "meltiply_rls"],
        [systemUrl, "meltiply_system"],
      ]),
    ),
  });
  expect(result).toEqual({ status: "verified" });
});

test("database role verification rejects duplicate, bypassing, and superuser roles", async () => {
  const duplicateMessage = await rejectionMessage(
    assertDatabaseRoles({
      environment: {
        MELTIPLY_AUTHENTICATED_DATABASE_URL: authenticatedUrl,
        MELTIPLY_SYSTEM_DATABASE_URL: authenticatedUrl,
      },
      clientFactory: clientFactory(new Map([[authenticatedUrl, "meltiply_rls"]])),
    }),
  );
  expect(duplicateMessage).toMatch(/must connect as database role/);

  const unsafeMessage = await rejectionMessage(
    assertDatabaseRoles({
      environment: {
        MELTIPLY_AUTHENTICATED_DATABASE_URL: authenticatedUrl,
        MELTIPLY_SYSTEM_DATABASE_URL: systemUrl,
      },
      clientFactory: clientFactory(
        new Map([
          [authenticatedUrl, "meltiply_rls"],
          [systemUrl, "meltiply_system"],
        ]),
        (user) => rowsFor(user, { superuser: true }),
      ),
    }),
  );
  expect(unsafeMessage).toMatch(/NOBYPASSRLS and NOSUPERUSER/);
});
