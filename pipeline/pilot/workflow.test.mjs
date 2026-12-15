import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createScreenHandler,BRANCH } from "../../api/job-pilot-screen.mjs";
import { createNotion } from "./workflow-notion.mjs";
import { createSources, greenhouseBoard } from "./workflow-sources.mjs";
import { entry,runWorkflow } from "./workflow.mjs";
import { executeRequest, acknowledgeRecommendation, restrictToOneLiveSearch } from "./workflow-runner.mjs";
import { ref } from "./ranked-intake.mjs";
import { progressFrame } from "./workflow-progress.mjs";

const evidence=[{id:"A",fact:"개인 문서에서 선별한 가상 React 제품 운영 근거"}];
const makers={
  wanted:n=>"https://www.wanted.co.kr/wd/"+n,
  jobkorea:n=>"https://www.jobkorea.co.kr/Recruit/GI_Read/"+n,
  remember:n=>"https://career.rememberapp.co.kr/job/posting/"+n,
  company:n=>"https://careers.daangn.com/jobs/role/"+n+"/",
  groupby:n=>"https://groupby.kr/positions/"+n,
};
function job(id,site="wanted",options={}){
  const url=makers[site](id);
  return {company:"테스트 회사 "+id,title:"Frontend Engineer",url,location:"서울",seniority:"3~8년",
    aliases:[],terms:"React 기반 웹 제품 운영 경력 3년",role:"product",roleVerified:true,roleSourceUrl:url,
    size:{min:50,max:null,verified:true,sourceUrl:url},status:"open",...options};
}
const fakeJson=(x,status=200)=>new Response(JSON.stringify(x),{status});
const sample = key=>({key,title:"sample",company:"company",terms:"React",location:"서울",seniority:"3년",priority:"1순위"});

test("40/4 full flow: keys absent, 4 applied excluded, same listing across sources, real-stage bounds",async()=>{
  const history=[1,2,3,4].map(n=>({...job(n),status:"지원 완료"}));
  const all=[...history.map(x=>({...x,status:"open",url:x.url+"?track=1"}))];
  for(const [i,site] of ["wanted","jobkorea","remember","company","groupby"].entries()){
    for(let count=0;count<8;count++)all.push(job(100*(i+1)+count,site));
  }
  all.push({...job(100,"remember"),aliases:[job(100).url]});
  const observed={screen:0,review:0,draft:0,final:0,stored:0};
  const marks=[];
  const adapters={
    collect:async()=>({jobs:all,sources:{saramin:"not_configured"}}),
    lookup:async()=>{throw Error("link path not expected");},
    screen:async jobs=>{observed.screen++; assert.equal(jobs.length,20);
      return {scores:jobs.map((j,i)=>({key:j.key,score:100-i,mandatoryFit:"yes"})),usage:{calls:1}};},
    review:async()=>{observed.review++;
      return observed.review<=3 ? {decision:"recommend",mandatoryFit:observed.review===3?"unknown":"yes",evidenceIds:["A"],reason:"맞음"}
        :{decision:"hold",reason:"필수 조건 확인 필요"};},
    draft:async()=>{observed.draft++;return {text:"개인초안_그룹에보내지않음"};},
    finalCheck:async()=>{observed.final++;return observed.final===1?{approved:true,issues:[]}:{approved:false,issues:["근거 누락"]};},
  };
  const dir=await mkdtemp(join(tmpdir(),"workflow-e2e-"));
  try{
    const notion={load:async()=>history,store:async(item)=>{observed.stored++; return {notionUrl:"https://notion.so/sample-"+observed.stored,created:true};}};
    const input={request:{mode:"search"},runId:"tg-987",dir,evidence,adapters,notion,progress:(s,n)=>marks.push([s,n])};
    const {results,message}=await executeRequest(input);
    assert.equal(results.alreadyApplied,4);
    assert.equal(results.perPlatform.saramin,0);
    assert.equal(results.supplemental.company+results.supplemental.groupby,16);
    assert.equal(results.firstPassCount,40);
    assert.equal(results.items.length,4);
    assert.ok(results.duplicateCount>=1);
    assert.deepEqual(observed,{screen:2,review:4,draft:2,final:2,stored:40});
    assert.equal(results.items.filter(x=>x.draftState==="verified").length,1);
    assert.ok(!message.includes("개인초안"));
    const privateResult=JSON.parse(await readFile(join(dir,"tg-987.json"),"utf8"));
    assert.equal(privateResult.items[0].draft,"개인초안_그룹에보내지않음");
    await assert.rejects(()=>executeRequest(input),/duplicate_request/);
    assert.equal(observed.screen,2);
    assert.deepEqual(marks.slice(0,5),[["history_started",undefined],["collect_started",undefined],
      ["intake_ready",40],["screen_started",40],["screen_complete",4]]);
    assert.deepEqual(marks.at(-1),["notion_complete",40]);
    assert.ok(marks.every(([s,n])=>progressFrame(s,n)));
    assert.equal(progressFrame("secret"), null);
    assert.equal(progressFrame("review_started",999), null);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test("direct link never calls search, screen, or writer when verifier holds",async()=>{
  const item=job(1,"company");
  assert.deepEqual(entry("검증이","검토해줘 "+item.url),{mode:"link",url:item.url});
  const denied=async()=>assert.fail("unexpected call");
  const result=await runWorkflow({request:{mode:"link",url:item.url},history:[],evidence,adapters:{
    collect:denied,screen:denied,draft:denied,finalCheck:denied,
    lookup:async()=>[item],review:async()=>({decision:"hold",reason:"필수 요건"}),}});
  assert.equal(result.items.length,1);
  assert.equal(result.usage.firstPassCalls,0);
  assert.equal(result.items[0].decision,"hold");
  await assert.rejects(()=>runWorkflow({request:{mode:"link",url:item.url},history:[],evidence,adapters:{
    lookup:async()=>[job(9)],}}),/not authorized/);
});
test("first pass provider rejects production, secrets missing, >20, duplicate keys, and retries none",async()=>{
  const good="a".repeat(64), make=(payload,key=good)=>new Request("https://pilot.example/api/job-pilot-screen",{
    method:"POST",headers:{authorization:"Bearer "+key,"content-type":"application/json"},body:JSON.stringify(payload),});
  const base={VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_REF:BRANCH,PILOT_BRIDGE_TOKEN:good,PILOT_GENERATION_ENABLED:"1",GEMINI_API_KEY:"fake"};
  let calls=0;
  const fn=async (url,opts)=>{calls++;assert.equal(new URL(url).hostname,"generativelanguage.googleapis.com");
    assert.equal(opts.headers["x-goog-api-key"],"fake");assert.equal(opts.redirect,"error");
    return fakeJson({usageMetadata:{promptTokenCount:100,candidatesTokenCount:50,thoughtsTokenCount:25},
      candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify({scores:[{key:"wanted:1",score:90,mandatoryFit:"yes"},
      {key:"not:input",score:100,mandatoryFit:"yes"}]})}]}}]});};
  const data={jobs:[sample("wanted:1")],evidence};
  for(const [env,body,secret,want] of [[{...base,VERCEL_ENV:"production"},data,good,404],
      [{...base,PILOT_GENERATION_ENABLED:"0"},data,good,503],[base,data,"bad",401],
      [base,{...data,jobs:Array.from({length:21},(_,i)=>sample("wanted:"+i))},good,400],
      [base,{...data,jobs:[sample("wanted:1"),sample("wanted:1")]},good,400]]){
    const res=await createScreenHandler({env,sendGemini:fn})(make(body,secret));
    assert.equal(res.status,want);
  }
  assert.equal(calls,0);
  const pass=await (await createScreenHandler({env:base,sendGemini:fn})(make(data))).json();
  assert.equal(calls,1);assert.equal(pass.usage.output,75);assert.equal(pass.scores.length,1);
  assert.ok(!JSON.stringify(pass).includes("fake"));
});
test("Notion adapter protects old status and only appends known source aliases",async()=>{
  const ds="437afbfc-cc56-8192-b10d-000b3b4b7818", page="11111111-1111-1111-1111-111111111111";
  const saved=[];let read=0;
  const request=async (url,opts)=>{
    const b=JSON.parse(opts.body);
    if(url.includes("/query")){
      read++;
      if(read===1)return fakeJson({results:[],has_more:true,next_cursor:"next"});
      assert.equal(b.start_cursor,"next");
      return fakeJson({results:[{id:page,url:"https://app.notion.com/p/sample",properties:{
        "공고 식별 키":{rich_text:[{plain_text:"wanted:1"}]},"지원 상태":{select:{name:"지원 완료"}}}}],has_more:false});
    }
    saved.push({url,method:opts.method,properties:b.properties});
    return fakeJson({id:page,url:"https://app.notion.com/p/sample"});
  };
  const notion=createNotion({token:"mock",dataSourceId:ds,request});
  const history=await notion.load();
  assert.equal(history[0].status,"지원 완료");
  await notion.store({key:"wanted:1",url:job(1).url,priority:"1순위",aliases:[job(10,"remember").url]},history);
  assert.equal(saved[0].method,"PATCH");
  assert.deepEqual(Object.keys(saved[0].properties),["보조 출처 URL"]);
  const same=await notion.store({key:"wanted:1",url:job(1).url,priority:"1순위",aliases:[]},history);
  assert.equal(same.created,false);
  assert.equal(saved.length,1);
});
test("approved company feed hits only official endpoint; curated Groupby is supplemental and direct lookup doesn't scrape",async()=>{
  const calls=[];
  const request=async (url)=>{calls.push(url);return fakeJson({jobs:[{id:12,title:"Frontend",absolute_url:"https://boards.greenhouse.io/sample/jobs/12"}]});};
  assert.equal((await greenhouseBoard({board:"sample",company:"sample",request})).state,"not_configured");
  const src=createSources({reviewedListings:[job(1,"groupby")],companyBoards:[{board:"sample",company:"sample",enabled:true}]},{request});
  assert.equal((await src.lookup(job(1,"groupby").url)).length,1);
  assert.equal((await src.lookup(job(2,"groupby").url)).length,0);
  assert.deepEqual(calls,[]);
  const r=await src.collect();
  assert.deepEqual(calls,["https://boards-api.greenhouse.io/v1/boards/sample/jobs"]);
  assert.equal(r.jobs.length,2);assert.equal(r.jobs[1].roleVerified,false);
  assert.equal(r.sources.saramin,"not_configured");
  assert.equal(ref(r.jobs[1].url).key,"company:greenhouse:sample:12");
});

test("two rounds persist all ten, show four once, carry remaining, and respect a manual selection",async()=>{
  const ds="437afbfc-cc56-8192-b10d-000b3b4b7818";
  const properties={"추천 후보 스냅샷":{type:"rich_text"},"마지막 1차 분석일":{type:"date"},"마지막 추천 표시일":{type:"date"}};
  const pages=[];
  const newPage=(properties)=>{const id="11111111-1111-1111-1111-"+String(pages.length+1).padStart(12,"0");
    const page={id,url:"https://app.notion.com/p/"+id,properties};pages.push(page);return page;};
  const findKey=(key)=>pages.find(x=>x.properties["공고 식별 키"].rich_text[0].text.content===key);
  const fields=(page)=>page.properties;
  let round=1;
  const network=async(url,opts)=>{
    if(opts.method==="GET"&&url.endsWith(ds))return fakeJson({properties});
    const body=JSON.parse(opts.body);
    if(url.endsWith("/query"))return fakeJson({results:pages,has_more:false});
    if(opts.method==="PATCH"){
      const page=pages.find(x=>url.endsWith(x.id));assert.ok(page);
      Object.assign(page.properties,body.properties);
      return fakeJson(page);
    }
    return fakeJson(newPage(body.properties));
  };
  const notion=createNotion({token:"not-used",dataSourceId:ds,request:network});
  const now=Date.parse("2026-12-15T02:30:00Z");
  const reviewed=[];
  const adapters={
    collect:async()=>({jobs:round===1?Array.from({length:10},(_,i)=>job(i+21)):
      [job(41,"jobkorea"),job(42,"jobkorea"),job(22,"remember",{company:"테스트 회사 22",aliases:[job(22).url]}),
       job(21),job(27,"wanted",{status:"closed"})]}),
    screen:async jobs=>({scores:jobs.map(j=>({key:j.key,score:100-Number(j.key.split(":").at(-1)),mandatoryFit:"yes"})),usage:{calls:1}}),
    review:async job=>{reviewed.push(job.key);return {decision:"recommend",mandatoryFit:"yes",reason:"가상 근거",evidenceIds:["A"]};},
    draft:async()=>({text:"가상 초안"}),finalCheck:async()=>({approved:true,issues:[]})
  };
  const dir=await mkdtemp(join(tmpdir(),"carry-rounds-"));
  try{
    const input={request:{mode:"search"},dir,adapters,evidence,notion};
    const one=await executeRequest({...input,runId:"tg-round-one",now});
    assert.equal(pages.length,10);
    assert.deepEqual(one.results.reviewQueue,["wanted:21","wanted:22","wanted:23","wanted:24"]);
    assert.equal(fields(findKey("wanted:21"))["마지막 추천 표시일"],undefined);
    assert.equal(fields(findKey("wanted:29"))["마지막 1차 분석일"].date.start,"2026-12-15");
    // Simulate the visible Telegram edit succeeding only after the pending rows were safely saved.
    assert.equal(await acknowledgeRecommendation({notion,dir,runId:"tg-round-one"}),4);
    assert.equal(await acknowledgeRecommendation({notion,dir,runId:"tg-round-one"}),0);
    assert.ok(fields(findKey("wanted:22"))["마지막 추천 표시일"].date.start);
    fields(findKey("wanted:21"))["지원 상태"]={select:{name:"지원 예정"}};
    const selectedMark=JSON.stringify(fields(findKey("wanted:21"))["지원 상태"]);
    const priorSnapshot=JSON.parse(fields(findKey("wanted:29"))["추천 후보 스냅샷"].rich_text.map(x=>x.text.content).join(""));
    round=2;
    reviewed.length=0;
    const two=await executeRequest({...input,runId:"tg-round-two",now:now+60*60*1000});
    assert.deepEqual(reviewed,["wanted:25","wanted:26","wanted:28","wanted:29"]);
    assert.equal(two.results.reusedCount,5);
    assert.equal(fields(findKey("wanted:27"))["모집 상태"].select.name,"마감");
    const afterSnapshot=JSON.parse(fields(findKey("wanted:29"))["추천 후보 스냅샷"].rich_text.map(x=>x.text.content).join(""));
    assert.equal(afterSnapshot.snapshot.checkedAt,priorSnapshot.snapshot.checkedAt);
    assert.match(two.message,/테스트 회사 25/);
    assert.doesNotMatch(two.message,/테스트 회사 (21|22|23|24|27)/);
    assert.equal(JSON.stringify(fields(findKey("wanted:21"))["지원 상태"]),selectedMark);
    const history=await notion.load();
    assert.equal(history.filter(x=>x.pool?.pendingRun==="tg-round-two").length,4);
    assert.equal(history.filter(x=>x.pool?.recommendedOn).length,4);
    assert.equal(await acknowledgeRecommendation({notion,dir,runId:"tg-round-two"}),4);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test("stale unsent candidates need fresh source confirmation; unacknowledged or rejected rows do not reappear", async()=>{
  const initial=job(55);
  const now=Date.parse("2026-12-20T02:30:00Z");
  const old={...initial,status:"검토 중",pool:{snapshot:{...initial,checkedAt:"2026-12-15T02:30:00Z"}}};
  const source=async jobs=>(await runWorkflow({now,history:[old],request:{mode:"search"},evidence,adapters:{
    collect:async()=>({jobs}),screen:async batch=>({scores:batch.map(j=>({key:j.key,score:90,mandatoryFit:"yes"}))}),
    review:async()=>({decision:"hold"})
  }})).firstPassCount;
  assert.equal(await source([]),0);
  assert.equal(await source([{...initial,checkedAt:new Date(now).toISOString()}]),1);
  old.pool.pendingRun="tg-unacknowledged";
  assert.equal(await source([initial]),0);
  old.pool.pendingRun=null;
  old.status="제외";
  assert.equal(await source([initial]),0);
});

test("missing Notion pool properties block work before any provider or model call",async()=>{
  const notion=createNotion({token:"not-used",dataSourceId:"437afbfc-cc56-8192-b10d-000b3b4b7818",request:async(_url,opts)=>{
    assert.equal(opts.method,"GET");
    return fakeJson({properties:{}});
  }});
  const dir=await mkdtemp(join(tmpdir(),"pool-preflight-"));
  try{
    await assert.rejects(()=>executeRequest({request:{mode:"search"},runId:"schema-missing",dir,notion,evidence,
      adapters:{collect:async()=>assert.fail("paid path must not start")}}),/notion_pool_fields_missing/);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test("on-demand preview probe performs no paid generation and limits real requests to one public job",async()=>{
  const token="ab".repeat(32), env={VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_REF:BRANCH,PILOT_BRIDGE_TOKEN:token,
    PILOT_GENERATION_ENABLED:"1",GEMINI_API_KEY:"test-placeholder"};
  let calls=0;
  const handler=createScreenHandler({env,sendGemini:async()=>{calls++;
    return fakeJson({usageMetadata:{promptTokenCount:1,candidatesTokenCount:2},candidates:[{finishReason:"STOP",
      content:{parts:[{text:JSON.stringify({scores:[{key:"wanted:31",score:70,mandatoryFit:"unknown"}]})}]}}]});
  }});
  const make=(body,probe=false,key=token)=>new Request("https://example.test/api/job-pilot-screen",{
    method:"POST",headers:{authorization:"Bearer "+key,"content-type":"application/json",...(probe?{"x-job-pilot-probe":"1"}:{})},
    body:JSON.stringify(body)
  });
  assert.equal((await handler(make({},true,"bad"))).status,401);
  assert.deepEqual(await (await handler(make({},true))).json(),{ready:true,maxJobs:1});
  assert.equal((await handler(make({jobs:[sample("wanted:31"),sample("wanted:32")],evidence}))).status,400);
  assert.equal(calls,0);
  assert.equal((await handler(make({jobs:[sample("wanted:31")],evidence}))).status,200);
  assert.equal(calls,1);
});

test("independent Telegram requests cannot consume a second paid pilot permit, even on uncertain result",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"paid-once-"));
  let calls=0,ready=false;
  const screen=Object.assign(async ()=>{calls++;throw Error("unknown provider outcome");},{
    probe:async()=>{if(!ready)throw Error("not yet enabled");return true;}
  });
  try {
    const guarded=restrictToOneLiveSearch({screen,collect:async()=>({jobs:[job(31),job(32)]})},dir);
    await assert.rejects(()=>guarded.collect(),/single_candidate_required/);
    await assert.rejects(()=>guarded.screen([sample("wanted:31")],evidence),/not yet enabled/);
    assert.equal(calls,0);
    ready=true;
    await assert.rejects(()=>guarded.screen([sample("wanted:31")],evidence),/unknown provider outcome/);
    await assert.rejects(()=>guarded.screen([sample("wanted:31")],evidence),/paid_pilot_used/);
    assert.equal(calls,1);
  } finally {await rm(dir,{recursive:true,force:true});}
});
