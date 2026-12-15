import { open, mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { entry, runWorkflow, telegramSummary } from "./workflow.mjs";
import { createSources } from "./workflow-sources.mjs";
import { createNotion } from "./workflow-notion.mjs";
import { createAgentAdapters, createScreenClient } from "./workflow-agents.mjs";
import { progressFrame, runProgressDemo } from "./workflow-progress.mjs";

export async function executeRequest({request,runId,dir,history,adapters,evidence,notion,progress=()=>{}}){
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
    const existing=history??await notion.load();
    const results=await runWorkflow({request,history:existing,evidence,adapters,progress});
    let writeErrors=false;
    let savedCount=0;
    if(results.items.length) progress("notion_started",results.items.length);
    for(const item of results.items){
      if(writeErrors)break;
      try{const s=await notion.store(item,existing);item.notionUrl=s.notionUrl;savedCount++;}
      catch{writeErrors=true;}
    }
    if(results.items.length) progress(writeErrors?"notion_partial":"notion_complete",savedCount);
    results.writeErrors=writeErrors;
    const temp=artifact+".tmp";
    await writeFile(temp,JSON.stringify(results,null,2),{encoding:"utf8",mode:0o600,flag:"wx"});
    await rename(temp,artifact);
    const message=telegramSummary(results,runId)+(writeErrors?"\n노션 저장에 실패한 항목이 있어 자동 재시도는 하지 않았어요.":"");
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

if(process.argv[1] && process.argv[1].endsWith("workflow-runner.mjs")){
  const progress=(stage,count)=>{const line=progressFrame(stage,count);if(line)process.stderr.write(line);};
  if(process.argv[2]==="--progress-demo"){
    await runProgressDemo(progress);
  } else try{
    if(process.env.PILOT_WORKFLOW_ENABLED!=="1"||process.env.PILOT_LIVE_CALLS_APPROVED!=="yes")throw Error("disabled");
    const configPath=process.env.PILOT_WORKFLOW_CONFIG;
    if(!configPath||!process.env.PILOT_WORKFLOW_RESULTS)throw Error("missing configuration");
    const config=JSON.parse(await readFile(configPath,"utf8"));
    const [role,phrase,runId]=process.argv.slice(2);
    const request=entry(role,phrase);
    if(!request||request.mode==="invalid-link")throw Error("unsupported link");
    const sources=createSources(config,{saraminKey:process.env.PILOT_SARAMIN_ACCESS_KEY});
    const agents=await createAgentAdapters({codex:config.codex,claude:config.claude});
    const screen=request.mode==="search"?createScreenClient({url:config.previewScreenUrl,
      token:process.env.PILOT_BRIDGE_TOKEN,protectionSecret:process.env.PILOT_PREVIEW_AUTOMATION_SECRET}):undefined;
    const notion=createNotion({token:process.env.PILOT_NOTION_TOKEN,dataSourceId:config.notionDataSourceId});
    const {message}=await executeRequest({request,runId,dir:resolve(process.env.PILOT_WORKFLOW_RESULTS),
      evidence:config.evidence,adapters:{...sources,...agents,screen},notion,progress});
    // Chat safe only: confidential evidence, actual draft body and private file location stay local.
    process.stdout.write(JSON.stringify({ok:true,message})+"\n");
  }catch(e){
    const note={
      disabled:"실공고 자동 분석은 아직 꺼져 있어요.",
      duplicate_request:"이 요청은 이미 처리했거나 실행 중단 후 확인을 기다리고 있어요.",
      workflow_busy:"이미 다른 공고 실행을 처리 중이에요.",
    }[e?.message]??"설정 또는 실공고 처리 단계에서 멈췄어요. 비용이 생길 수 있어 자동 재시도하지 않았어요.";
    process.stdout.write(JSON.stringify({ok:false,message:note})+"\n");
    process.exitCode=1;
  }
}
