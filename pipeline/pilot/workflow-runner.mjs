import { open, mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { entry, runWorkflow, telegramSummary } from "./workflow.mjs";
import { createSources } from "./workflow-sources.mjs";
import { createNotion } from "./workflow-notion.mjs";
import { createAgentAdapters, createScreenClient } from "./workflow-agents.mjs";
import { ref, priority } from "./ranked-intake.mjs";
import { createJobMatchAdapters, jobMatchSql } from "./job-match-handoff.mjs";
import { progressFrame, runProgressDemo } from "./workflow-progress.mjs";

export async function executeRequest({request,runId,dir,history,adapters,evidence,notion,now=Date.now(),progress=()=>{}}){
  if(!/^[a-zA-Z0-9_-]{3,72}$/.test(runId??""))throw Error("invalid run id");
  await mkdir(dir,{recursive:true,mode:0o700});
  const lockPath=join(dir,"workflow.lock");
  const marker=join(dir,runId+".started");
  const artifact=join(dir,runId+".json");
  const lock=await open(lockPath,"wx",0o600).catch(()=>{throw Error("workflow_busy");});
  let started=false;
  try {
    // Durable idempotency per Telegram update. Leave a marker even if the network result is uncertain.
    await writeFile(marker,"started\n",{mode:0o600,flag:"wx"}).catch(()=>{throw Error("duplicate_request");});
    started=true;
    progress("history_started");
    if(request.mode==="search"&&notion.poolReady)await notion.poolReady();
    const existing=history??await notion.load();
    const results=await runWorkflow({request,history:existing,evidence,adapters,now,progress});
    let writeErrors=false;
    if(request.mode==="search"&&notion.markClosed){
      try{await notion.markClosed(results.confirmedClosed,existing);}catch{writeErrors=true;}
    }
    let savedCount=0;
    const checked=new Map(results.items.map(item=>[item.key,item]));
    const rows=request.mode==="search"?results.catalog:results.items;
    // Persist ordinary candidates first, then reserve only the IDs about to be shown.
    const ordered=[...rows].sort((a,b)=>(checked.get(a.key)?.decision==="recommend")-(checked.get(b.key)?.decision==="recommend"));
    if(ordered.length)progress("notion_started",ordered.length);
    for(const row of ordered){
      if(writeErrors)break;
      const item=checked.get(row.key);
      const pendingRun=request.mode==="search"&&item?.decision==="recommend"?runId:null;
      try{
        const saved=await notion.store({...row,decision:item?.decision},existing,{pendingRun,date:new Date(now)});
        if(item)item.notionUrl=saved.notionUrl;
        savedCount++;
      } catch {writeErrors=true;}
    }
    if(ordered.length)progress(writeErrors?"notion_partial":"notion_complete",savedCount);
    results.deliveryPending=request.mode==="search"&&!writeErrors&&results.items.some(x=>x.decision==="recommend");
    results.writeErrors=writeErrors;
    const temp=artifact+".tmp";
    await writeFile(temp,JSON.stringify(results,null,2),{encoding:"utf8",mode:0o600,flag:"wx"});
    await rename(temp,artifact);
    const message=writeErrors&&request.mode==="search"?
      "노션에 후보를 모두 기록하지 못해 신규 추천 알림은 보내지 않았어요. 중복 알림을 막기 위해 자동 재시도하지 않았어요.":
      telegramSummary(results,runId)+(writeErrors?"\n노션 저장에 실패한 항목이 있어 자동 재시도는 하지 않았어요.":"");
    return {message,results};
  } catch(error) {
    // Never propagate vendor bodies, headers, tokens or document contents to chat.
    if(started)await writeFile(join(dir,runId+".failed"),"stopped; check before retry\n",{mode:0o600,flag:"wx"}).catch(()=>{});
    throw error;
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

export function restrictToOneLiveSearch(adapters, dir) {
  return {
    ...adapters,
    async collect() {
      const result=await adapters.collect();
      const candidates=result.jobs.filter(job=>ref(job.url)&&priority(job).eligible&&job.status==="open");
      if(candidates.length>1)throw Error("single_candidate_required");
      return {...result,jobs:candidates};
    },
    async screen(jobs,evidence) {
      if(jobs.length!==1)throw Error("single_candidate_required");
      // Validate the protected route before consuming the one local paid-call permit.
      await adapters.screen.probe();
      const permit=join(dir,"one-paid-call.used");
      await writeFile(permit,"Reserved before paid call. Do not remove without confirming the provider result.\n",
        {encoding:"utf8",mode:0o600,flag:"wx"}).catch(e=>{
          if(e.code==="EEXIST")throw Error("paid_pilot_used");
          throw e;
        });
      return adapters.screen(jobs,evidence);
    },
  };
}

export async function acknowledgeRecommendation({notion,dir,runId}){
  if(!/^[a-zA-Z0-9_-]{3,72}$/.test(runId??""))throw Error("invalid run id");
  const lockPath=join(dir,"workflow.lock");
  const lock=await open(lockPath,"wx",0o600).catch(()=>{throw Error("workflow_busy");});
  try{
    const result=JSON.parse(await readFile(join(dir,runId+".json"),"utf8"));
    if(result.mode!=="search"||result.deliveryPending!==true)return 0;
    return await notion.markShown(runId,await notion.load());
  } finally {await lock.close();await unlink(lockPath);}
}

if(process.argv[1] && process.argv[1].endsWith("workflow-runner.mjs")){
  const progress=(stage,count)=>{const line=progressFrame(stage,count);if(line)process.stderr.write(line);};
  if(process.argv[2]==="--progress-demo"){
    await runProgressDemo(progress);
  } else try{
    if(process.env.PILOT_WORKFLOW_ENABLED!=="1")throw Error("disabled");
    const configPath=process.env.PILOT_WORKFLOW_CONFIG;
    if(!configPath||!process.env.PILOT_WORKFLOW_RESULTS)throw Error("missing configuration");
    const config=JSON.parse((await readFile(configPath,"utf8")).replace(/^\uFEFF/,""));
    const readOnly=config.liveMode==="job-match-readonly";
    const permitted=readOnly?process.env.PILOT_JOB_MATCH_APPROVED==="yes":
      config.liveMode==="one-public-job"&&process.env.PILOT_LIVE_CALLS_APPROVED==="yes";
    if(!permitted)throw Error("live_mode_missing");
    const dir=resolve(process.env.PILOT_WORKFLOW_RESULTS);
    const [role,phrase,runId]=process.argv.slice(2);
    const notion=createNotion({token:process.env.PILOT_NOTION_TOKEN,dataSourceId:config.notionDataSourceId});
    if(role==="--mark-shown"){
      const count=await acknowledgeRecommendation({notion,dir,runId:phrase});
      process.stdout.write(JSON.stringify({ok:true,count})+"\n");
    } else if(readOnly) {
      const request=entry(role,phrase);
      const probe=role==="--job-match-preflight";
      if(!probe&&request?.mode!=="search")throw Error("job_match_search_only");
      const sql=jobMatchSql(process.env.JOB_MATCH_READONLY_DATABASE_URL);
      const agents=probe?{}:await createAgentAdapters({codex:config.codex,claude:config.claude});
      const adapters=createJobMatchAdapters({sql,reviewed:config.reviewedListings,agents});
      if(probe){
        await notion.poolReady();
        const history=await notion.load();
        const intake=await adapters.collect();
        const scores=await adapters.reuseScreen(intake.jobs.map(job=>({key:ref(job.url)?.key})));
        const known=new Set(history.flatMap(job=>[job.url,...(job.aliases??[])]).map(u=>ref(u)?.key).filter(Boolean));
        process.stdout.write(JSON.stringify({ok:true,candidates:intake.jobs.length,
          readyForReview:scores.filter(score=>!known.has(score.key)).length, paidCalls:0})+"\n");
      }else{
        const {message,results}=await executeRequest({request,runId,dir,
          evidence:config.evidence,adapters,notion,progress});
        process.stdout.write(JSON.stringify({ok:true,message,deliveryPending:results.deliveryPending})+"\n");
      }
    } else {
      const request=entry(role,phrase);
      const probe=role==="--live-preflight";
      if(!probe&&request?.mode!=="search")throw Error("single_search_only");
      // Smoke test only uses a fresh, reviewed public listing. No unapproved site scraping or extra provider.
      const sources=createSources({reviewedListings:config.reviewedListings});
      const agents=await createAgentAdapters({codex:config.codex,claude:config.claude});
      const screen=createScreenClient({url:config.previewScreenUrl,
        token:process.env.PILOT_BRIDGE_TOKEN,protectionSecret:process.env.PILOT_PREVIEW_AUTOMATION_SECRET});
      const adapters=restrictToOneLiveSearch({...sources,...agents,screen},dir);
      if(probe){
        await notion.poolReady();
        await notion.load();
        await screen.probe();
        const intake=await adapters.collect();
        process.stdout.write(JSON.stringify({ok:true,notionReady:true,previewReady:true,publicCandidates:intake.jobs.length,paidCalls:0})+"\n");
      } else {
        const {message,results}=await executeRequest({request,runId,dir,
          evidence:config.evidence,adapters,notion,progress});
        // Chat safe only: confidential evidence, actual draft body and private file location stay local.
        process.stdout.write(JSON.stringify({ok:true,message,deliveryPending:results.deliveryPending})+"\n");
      }
    }
  }catch(e){
    const note={
      disabled:"실공고 자동 분석은 아직 꺼져 있어요.",
      live_mode_missing:"실공고 1건 시험 실행 설정이 필요해요. 유료 호출은 없었어요.",
      single_search_only:"이번 실공고 시험은 탐색이의 찾아줘 한 건만 열려 있어요.",
      paid_pilot_used:"예약된 유료 검증 1회를 이미 시도했어요. 자동 재호출하지 않아요.",
      single_candidate_required:"실공고 1건 시험에는 상태 확인이 끝난 후보 1건만 넣어야 해요.",
      job_match_readonly_missing:"Job Match 읽기 전용 연결이 아직 설정되지 않았어요. 새 분석은 호출하지 않았어요.",
      job_match_readonly_unavailable:"Job Match 읽기 전용 결과를 확인할 수 없었어요. 새 분석으로 자동 전환하지 않았어요.",
      job_match_search_only:"Job Match 결과 인계는 현재 탐색이의 찾아줘만 지원해요.",
      preview_not_armed:"Gemini Preview가 아직 활성화되지 않았어요. 유료 호출은 없었어요.",
      notion_pool_fields_missing:"노션의 후보 이력 필드가 준비되지 않아 모델 호출 전에 멈췄어요.",
      duplicate_request:"이 요청은 이미 처리했거나 실행 중단 후 확인을 기다리고 있어요.",
      workflow_busy:"이미 다른 공고 실행을 처리 중이에요.",
    }[e?.message]??"설정 또는 실공고 처리 단계에서 멈췄어요. 비용이 생길 수 있어 자동 재시도하지 않았어요.";
    process.stdout.write(JSON.stringify({ok:false,message:note})+"\n");
    process.exitCode=1;
  }
}
