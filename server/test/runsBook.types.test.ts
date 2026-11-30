// The runs page declares the /api/runs snapshot on its own (client/src/types.ts
// cannot import server files); this fails the typecheck if the two drift.

import test from "node:test";
import assert from "node:assert";
import type { RunRecord, Snapshot, Summary } from "../runsBook.ts";
import type { BookRun, BookSummary, RunsSnapshot } from "../../client/src/types.ts";

type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const runIsServer: Equals<BookRun, RunRecord> = true;
const summaryIsServer: Equals<BookSummary, Summary> = true;
const snapshotIsServer: Equals<RunsSnapshot, Snapshot> = true;

test("the client's runs types are the server's", () => {
  assert.ok(runIsServer && summaryIsServer && snapshotIsServer);
});
