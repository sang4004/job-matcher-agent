import {test} from "node:test";
import assert from "node:assert/strict";
import {runWorkflow} from "./workflow.mjs";
import {prepareJobMatchHandoff,readJobMatch,createJobMatchAdapters} from "./job-match-handoff.mjs";

const now=Date.parse("2026-12-15T06:00:00Z"), stamp="2026-12-15T05:00:00Z";
const url=(id=1)=>"https://www.wanted.co.kr/wd/"+id;
const rec=(id,patch={})=>({site:"wanted",url:url(id),company:"회사 "+id,title:"프론트엔드",screen_score:90-id,created_at:stamp,run_started_at:stamp,run_finished_at:stamp,...patch});
const verified=(u,patch={})=>({url:u,company:"회사",title:"프론트엔드",checkedAt:stamp,status:"open",mandatoryFit:"yes",role:"product",roleVerified:true,roleSourceUrl:u,size:{min:51,max:100,verified:true,sourceUrl:u},...patch});
test("reads only the small restricted view and suppresses database/vendor errors",async()=>{
  let query;
  assert.deepEqual(await readJobMatch(async(strings,...args)=>{query=strings.join("");assert.deepEqual(args,[]);return[];}),[]);
  assert.match(query,/FROM job_bot_read\.latest_recommendations/);
  assert.doesNotMatch(query,/\banalysis\b|evidence_units|raw_jobs/);
  await assert.rejects(readJobMatch(async()=>{throw Error("secret");}),/readonly_unavailable/);
});
test("reuse numeric scores, no model calls, maximum four",()=>{
  const rows=Array.from({length:6},(_,i)=>rec(i+1));
  const x=prepareJobMatchHandoff({rows,reviewed:rows.map(r=>verified(r.url)),now});
  assert.deepEqual(x.selected.map(j=>j.job.url),[url(1),url(2),url(3),url(4)]);
  assert.equal(x.newModelCalls,0);
});
test("old recommendation does not assert the listing is open or that a mandatory condition is met",()=>{
  const rows=[rec(1),rec(2),rec(3),rec(4,{created_at:"2026-12-01T00:00:00Z"}),rec(5,{site:"saramin"})];
  const reviewed=[verified(url(2),{mandatoryFit:"unknown"}),verified(url(3),{status:"closed"})];
  const x=prepareJobMatchHandoff({rows,reviewed,now});
  assert.equal(x.selected.length,0);
  assert.equal(x.rejected,2);
  assert.equal(x.queuedForReview,2);
});
test("Notion application history rules win even if the existing dashboard ranks it highest",()=>{
  const x=prepareJobMatchHandoff({rows:[rec(1)],reviewed:[verified(url(1))],history:[{url:url(1)+"?utm_source=previous",status:"지원 완료"}],now});
  assert.equal(x.selected.length,0);
  assert.equal(x.alreadyApplied,1);
});
test("Remember supplement requires manually verified score and does not bypass duplicates",()=>{
  const link="https://career.rememberapp.co.kr/job/posting/55";
  const x=prepareJobMatchHandoff({rows:[rec(1)],reviewed:[verified(url(1)),verified(link,{aliases:[url(1)],manualScore:95})],now});
  assert.equal(x.selected.length,1);
  assert.equal(x.duplicateCount,1);
  const y=prepareJobMatchHandoff({rows:[],reviewed:[verified(link)],now});
  assert.equal(y.selected.length,0);
  assert.equal(y.queuedForReview,1);
});

test("real workflow entry reuses scores, reviews before drafting, then independently verifies", async()=>{
  const steps=[];
  const agents={
    async review(){ steps.push("review"); return {decision:"recommend",mandatoryFit:"yes",evidenceIds:["case"]}; },
    async draft(){ steps.push("draft"); return {text:"확인된 경험으로 작성한 초안"}; },
    async finalCheck(){ steps.push("final"); return {approved:true,issues:[]}; },
  };
  const row=rec(1,{created_at:"2026-12-15T05:00:00.500Z"});
  const adapters=createJobMatchAdapters({sql:async()=>[row,rec(2)],reviewed:[verified(row.url)],now,agents});
  const result=await runWorkflow({request:{mode:"search"},history:[],evidence:[{id:"case",fact:"지원자 확인 근거"}],adapters,now});
  assert.deepEqual(steps,["review","draft","final"]);
  assert.equal(result.usage.firstPassCalls,0);
  assert.equal(result.items[0].draftState,"verified");
});
