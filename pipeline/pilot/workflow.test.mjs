import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createScreenHandler,BRANCH } from "../../api/job-pilot-screen.mjs";
import { createNotion } from "./workflow-notion.mjs";
import { createSources, greenhouseBoard } from "./workflow-sources.mjs";
import { entry,runWorkflow } from "./workflow.mjs";
import { executeRequest } from "./workflow-runner.mjs";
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

test("20/5 full flow: keys absent, 4 applied excluded, same listing across sources, real-stage bounds",async()=>{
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
    assert.equal(results.supplemental.company+results.supplemental.groupby,5);
    assert.equal(results.firstPassCount,20);
    assert.equal(results.items.length,5);
    assert.ok(results.duplicateCount>=1);
    assert.deepEqual(observed,{screen:1,review:5,draft:2,final:2,stored:5});
    assert.equal(results.items.filter(x=>x.draftState==="verified").length,1);
    assert.ok(!message.includes("개인초안"));
    const privateResult=JSON.parse(await readFile(join(dir,"tg-987.json"),"utf8"));
    assert.equal(privateResult.items[0].draft,"개인초안_그룹에보내지않음");
    await assert.rejects(()=>executeRequest(input),/duplicate_request/);
    assert.equal(observed.screen,1);
    assert.deepEqual(marks.slice(0,5),[["history_started",undefined],["collect_started",undefined],
      ["intake_ready",20],["screen_started",20],["screen_complete",5]]);
    assert.deepEqual(marks.at(-1),["notion_complete",5]);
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
