import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLive } from "./live.ts";

test("live path with mocked browser and Gemini: bounded, private and isolated", async () => {
  const dir = await mkdtemp(join(tmpdir(), "matcher-live-test-"));
  process.env.PILOT_PROFILE_PATH = join(dir, "profile.json");
  process.env.PILOT_GEMINI_API_KEY = "fixture-token";
  const profile = { summary:"가상", totalYears:5, currentRole:"FE", coreSkills:[], otherSkills:[], domains:[], strengths:[],projects:[] };
  await writeFile(process.env.PILOT_PROFILE_PATH, JSON.stringify({
    profile, search:{}, education:"가상", evidence:[{id:"A",body:"가상 사례"}],
  }));
  const jobs = Array.from({ length:4 }, (_,i) => ({ id:i+1, position:"테스트", company:{name:"회사"+i} }));
  const browser = {
    close: async () => {},
    newContext: async () => ({
      route: async () => {},
      request: { get: async () => ({ ok: () => true, json: async () => ({ data:jobs }) }) },
      newPage: async () => {
        let url;
        const locator = { first: () => locator, waitFor: async () => {},
          isVisible: async () => true, isEnabled: async () => true,
          innerText: async () => "포지션 상세\n마감일\n상시채용" };
        return { goto: async (value) => { url=value; return {ok:()=>true}; }, url: () => url,
          getByRole: () => locator, locator: () => locator, close: async () => {} };
      },
    }),
  };
  let calls=0;
  try {
    const result = await runLive(["wanted_1"], {
      launch: async () => browser,
      request: async (url, opts) => {
        assert.ok(url.startsWith("https://generativelanguage.googleapis.com/"));
        assert.equal(opts.headers["x-goog-api-key"], "fixture-token");
        const body = JSON.parse(opts.body);
        if (++calls === 1) assert.ok(!JSON.stringify(body.contents).includes("wanted_1"));
        const data = calls === 1 ? {ids:["wanted_2","wanted_3","wanted_4"]} : calls === 5 ?
          {text:"검토용 초안",evidenceIds:["A"]} :
          {decision:"recommend",score:83,reason:"검토용",checks:"확인",mandatoryRequirementsVerified:true,evidenceIds:["A"]};
        return new Response(JSON.stringify({ candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify(data)}]}}],
          usageMetadata:{promptTokenCount:100,candidatesTokenCount:50,thoughtsTokenCount:25}}), {status:200});
      },
    });
    assert.equal(result.status,"complete");
    assert.equal(result.candidates.length,3);
    assert.equal(result.draft.text,"검토용 초안");
    assert.equal(result.usage.calls,5);
    assert.equal(result.usage.output,375);
  } finally {
    delete process.env.PILOT_PROFILE_PATH;
    delete process.env.PILOT_GEMINI_API_KEY;
    await rm(dir,{recursive:true,force:true});
  }
});
