import assert from "node:assert/strict";
import test from "node:test";
import { loadAnalysisPool, screenWithinBudget } from "./analysis-budget";

test("default analysis never reads the old pool, even if no collector succeeded", async () => {
  let reads = 0;
  const recent = async () => { reads++; return [{ id: "old" }]; };
  assert.deepEqual(await loadAnalysisPool([], false, recent), []);
  assert.deepEqual(await loadAnalysisPool([{ id: "new" }], false, recent), [{ id: "new" }]);
  assert.equal(reads, 0);
  assert.deepEqual(await loadAnalysisPool([], true, recent), [{ id: "old" }]);
  assert.equal(reads, 1);
});

test("an empty eligible pool never calls Gemini screening", async () => {
  assert.deepEqual(await screenWithinBudget([], 8, async () => {
    assert.fail("Gemini screener must not be called");
  }), []);
});

test("hard cap stays at four; duplicate and unknown AI job IDs are ignored", async () => {
  const jobs = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id }));
  let calls = 0;
  const result = await screenWithinBudget(jobs, 99, async (pool, limit) => {
    calls++;
    assert.equal(pool.length, 6);
    assert.equal(limit, 4);
    return ["missing", "a", "a", "b", "c", "d", "e"].map((jobId) => ({ jobId }));
  });
  assert.equal(calls, 1);
  assert.deepEqual(result.map(({ jobId }) => jobId), ["a", "b", "c", "d"]);
});

test("a lower configured budget is honored", async () => {
  const jobs = [{ id: "a" }, { id: "b" }];
  const result = await screenWithinBudget(jobs, 1, async (_pool, limit) => {
    assert.equal(limit, 1);
    return [{ jobId: "a" }, { jobId: "b" }];
  });
  assert.deepEqual(result, [{ jobId: "a" }]);
});
