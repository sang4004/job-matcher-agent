import assert from "node:assert/strict";
import test from "node:test";
import { fixtureRun } from "./fixture.mjs";
import { chargedUsage, coordinate, eligibility, wantedUrl } from "./core.mjs";

test("new jobs get unique results, capped at three with one draft", async () => {
  const result = await fixtureRun("ok");
  assert.equal(result.candidates.length, 3);
  assert.equal(result.draft.jobId, "sample_2");
  assert.equal(result.usage.calls, 4);
});
test("no match and unverified match never draft", async () => {
  const empty = await fixtureRun("empty");
  const hold = await fixtureRun("hold");
  assert.deepEqual([empty.status, empty.draft, empty.usage.calls], ["empty", null, 0]);
  assert.deepEqual([hold.draft, hold.usage.calls], [null, 1]);
  assert.ok(hold.candidates.every((x) => x.decision === "hold"));
});
test("prevent non-Wanted URLs and misleading job status", () => {
  assert.equal(wantedUrl("https://www.wanted.co.kr.evil.example/wd/1"), null);
  assert.equal(wantedUrl("https://u@www.wanted.co.kr/wd/1"), null);
  assert.equal(wantedUrl("https://www.wanted.co.kr/wd/1?ref=x"), "https://www.wanted.co.kr/wd/1");
  assert.equal(eligibility("마감일 ••", true, true), "unknown");
  assert.equal(eligibility("마감일 상시채용", true, true), "open");
  assert.equal(eligibility("마감일 상시채용\n채용 마감", true, true), "closed");
  assert.equal(eligibility("마감일 2026. 2. 30", true, true), "unknown");
  assert.equal(eligibility("마감일 2020. 1. 1", true, true), "closed");
});
test("failed analysis preserves other candidates and never fabricates a draft", async () => {
  const result = await coordinate({
    collect: async () => [{id:"a", url:"https://www.wanted.co.kr/wd/1"}, {id:"b", url:"https://www.wanted.co.kr/wd/2"}],
    screen: async () => [{jobId:"b"}, {jobId:"b"}, {jobId:"a"}, {jobId:"bogus"}],
    verify: async () => "open",
    analyze: async (j) => { if (j.id === "b") throw Error("timeout"); return { decision: "hold", score: 80 }; },
    draft: async () => { throw Error("must not run"); }
  });
  assert.equal(result.candidates.length, 2);
  assert.equal(result.failures, 1);
  assert.equal(result.draft, null);
});
test("usage includes thinking and represents unknown charges explicitly", () => {
  assert.equal(chargedUsage([{model:"known",input:1000,output:2000,usageKnown:true}],
    {known:{input:2,output:12}}).estimatedUsd, 0.026);
  assert.equal(chargedUsage([{model:"known",input:0,output:0,usageKnown:false}], {}).estimatedUsd, null);
});
