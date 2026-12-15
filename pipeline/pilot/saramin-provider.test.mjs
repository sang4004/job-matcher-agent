import assert from "node:assert/strict";
import test from "node:test";
import { collectSaramin } from "./saramin-provider.mjs";
import { plan } from "./ranked-intake.mjs";

test("no network before configured and approved",async()=>{
  const request=()=>{throw Error("do not call")};
  assert.equal((await collectSaramin({key:"mock",request,keyword:"웹"})).state,"not_configured");
  assert.equal((await collectSaramin({approved:true,key:"mock",request,keyword:"웹",count:26})).state,"invalid_request");
});
test("approved mock preserves canonical IDs, status and evidence uncertainty",async()=>{
  let calls=0;
  const request=async(raw,opts)=>{
    calls++;
    const u=new URL(raw);
    assert.equal(u.origin,"https://oapi.saramin.co.kr");
    assert.equal(u.searchParams.get("access-key"),"fake-key");
    assert.equal(opts.redirect,"error");
    return new Response(JSON.stringify({jobs:{job:[
      {url:"http://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=123&utm_source=saramin",active:1,
        company:{detail:{name:"가상"}},position:{title:"Product Engineer"}},
      {url:"https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=123",active:1,
        company:{detail:{name:"가상"}},position:{title:"Product Engineer"}},
      {url:"https://example.org",active:1,company:{detail:{name:"가상"}},position:{title:"Product Engineer"}},
    ]}}));
  };
  const result=await collectSaramin({approved:true,key:"fake-key",request,keyword:"React"});
  assert.equal(calls,1);
  assert.equal(result.jobs.length,1);
  assert.equal(result.jobs[0].url,"https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=123");
  assert.equal(result.jobs[0].status,"open");
  const out=plan({jobs:result.jobs,history:[]});
  assert.equal(out.shortlist.length,0);
  assert.equal(out.deferred[0].reason,"확인 필요");
  assert.ok(!JSON.stringify(result).includes("fake-key"));
});
test("source denial has no retry or alternate endpoint",async()=>{
  let calls=0;
  const r=await collectSaramin({approved:true,key:"fake-key",keyword:"React",
    request:async()=>{calls++;return new Response("private", {status:403});}});
  assert.equal(calls,1);
  assert.deepEqual(r,{state:"source_error",statusCode:403,jobs:[]});
});
