import { DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { EffectTransactionClient } from "../src";
import { executeTypedQuery, typedSql } from "../src/typed-sql";

function recordingClient(failure: DatabaseError) {
  const sent: unknown[] = [];
  const client: EffectTransactionClient = {
    query: (text, values) => {
      sent.push([text, values]);
      return Effect.fail(failure);
    },
  };
  return { client, sent };
}

const profiles = typedSql.selectFrom("brand_profiles");

describe("executeTypedQuery", () => {
  it("sends values as parameters on the transaction client and keeps its errors", async () => {
    const failure = new DatabaseError({ cause: null, message: "Database query failed" });
    const { client, sent } = recordingClient(failure);

    const error = await Effect.runPromise(
      Effect.flip(executeTypedQuery(client, profiles.select("name").where("id", "=", "'; --"))),
    );

    expect(error).toBe(failure);
    expect(sent).toEqual([['select "name" from "brand_profiles" where "id" = $1', ["'; --"]]]);
  });

  it("rejects at type-check what the schema does not allow", () => {
    const mistakes = [
      // @ts-expect-error -- unknown column
      () => profiles.select("colour"),
      // @ts-expect-error -- mistyped parameter
      () => profiles.where("name", "=", 1),
      // @ts-expect-error -- missing required columns
      () => typedSql.insertInto("brand_profiles").values({ name: "Alpha" }),
      // @ts-expect-error -- null for a NOT NULL column
      () => typedSql.updateTable("brand_profiles").set({ color: null }),
    ];

    expect(mistakes).toHaveLength(4);
  });
});
