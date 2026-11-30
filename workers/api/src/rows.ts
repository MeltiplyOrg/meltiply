import { Effect } from "effect";

export function firstRowEffect<Row>(rows: readonly Row[], statement: string): Effect.Effect<Row> {
  const row = rows[0];
  return row === undefined
    ? Effect.die(new TypeError(`${statement} returned no row`))
    : Effect.succeed(row);
}
