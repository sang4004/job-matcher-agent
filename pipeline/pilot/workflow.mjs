import { MAX_FIRST_PASS, MAX_DEEP, plan, pickDeep, ref } from "./ranked-intake.mjs";

export function entry(role, message) {
  const terms = String(message ?? "").trim().split(/\s+/);
  if (role === "탐색이" && terms.length === 1 && terms[0] === "찾아줘") return { mode: "search" };
  if (role === "검증이" && terms[0] === "검토해줘") {
    return terms.length === 2 && ref(terms[1]) ? {mode:"link",url:terms[1]} : {mode:"invalid-link"};
  }
  return null;
}
const validId=(x)=>typeof x==="string" && /^[a-zA-Z0-9:_-]{1,80}$/.test(x);
function evidenceFrom(evidence) {
  const list=new Map();
  for(const item of evidence ?? []) {
    if (validId(item?.id) && typeof item.fact==="string" && item.fact.trim() && item.fact.length<=480 && list.size<18) {
      list.set(item.id,{id:item.id,fact:item.fact.trim()});
    }
  }
  return list;
}
function selectEvidence(ids, evidence) {
  if (!Array.isArray(ids) || ids.length<1 || ids.length>4 || new Set(ids).size!==ids.length ||
      ids.some(id=>!evidence.has(id))) return null;
  return ids.map(id=>evidence.get(id));
}
function publicPacket(item) {
  return { key:item.key, title:item.job.title.slice(0,180), company:item.job.company.slice(0,120),
    terms:String(item.job.terms ?? "").slice(0,2400), location:String(item.job.location??"").slice(0,120),
    seniority:String(item.job.seniority??"").slice(0,120), priority:item.priority };
}
function safeDecision(review) {
  return ["recommend","hold","skip"].includes(review?.decision)?review.decision:"hold";
}

const SCREEN_BATCH = 20;
const validScore = (x, keys) => keys.has(x?.key) && Number.isInteger(x.score) &&
  x.score>=0 && x.score<=100 && ["yes","unknown","no"].includes(x.mandatoryFit);
const byteSize = (x) => Buffer.byteLength(JSON.stringify(x), "utf8");
async function screenBatches(entries, evidence, screen) {
  const scores=new Map(), batches=[];
  // Keep the existing guarded Preview contract: at most 20 per request, 2 requests per run.
  for(let begin=0;begin<entries.length;begin+=SCREEN_BATCH){
    let jobs=entries.slice(begin,begin+SCREEN_BATCH).map(publicPacket).map(x=>({...x,terms:x.terms.slice(0,1100)}));
    for (const limit of [640,320,160,0]) {
      if(byteSize({jobs,evidence})<=35000)break;
      jobs=jobs.map(x=>({...x,terms:x.terms.slice(0,limit),title:x.title.slice(0,120),
        company:x.company.slice(0,80),location:x.location.slice(0,55),seniority:x.seniority.slice(0,55)}));
    }
    if(byteSize({jobs,evidence})>35000)throw Error("first pass context too large");
    const out=await screen(jobs,evidence);
    if(!Array.isArray(out?.scores))throw Error("missing screening result");
    const keys=new Set(jobs.map(x=>x.key));
    for(const x of out.scores)if(validScore(x,keys)&&!scores.has(x.key))scores.set(x.key,x);
    batches.push(out.usage??null);
  }
  return {scores:[...scores.values()],batches};
}
function snapshot(item, now) {
  const {job}=item;
  return {url:job.url,company:job.company.slice(0,120),title:job.title.slice(0,180),
    location:String(job.location??"").slice(0,120),seniority:String(job.seniority??"").slice(0,120),
    terms:String(job.terms??"").slice(0,1100),size:job.size,role:job.role,roleVerified:true,
    roleSourceUrl:job.roleSourceUrl,status:"open",aliases:[...new Set(item.aliases)].filter(ref).slice(0,12),
    checkedAt:item.job.checkedAt??new Date(now).toISOString()};
}

export async function runWorkflow({request, history, evidence, adapters, now = Date.now(), progress = () => {}}) {
  if (!["search","link"].includes(request?.mode)) throw Error("invalid mode");
  if (!Array.isArray(history)) throw Error("history must be loaded before any work");
  const proof=evidenceFrom(evidence);
  if (!proof.size) throw Error("private evidence is required");

  progress(request.mode === "search" ? "collect_started" : "lookup_started");
  const intake = request.mode === "search"
    ? await adapters.collect()
    : { jobs: await adapters.lookup(request.url), sources: { direct: "checked" } };
  if (!Array.isArray(intake?.jobs)) throw Error("intake is incomplete");
  if (request.mode === "link") {
    const requested=ref(request.url)?.key;
    if(!requested || intake.jobs.length>1 || intake.jobs.some(j=>ref(j.url)?.key!==requested))
      throw Error("linked listing was not authorized");
  }
  const proposed=plan({jobs:intake.jobs,history,supplemental:true,reuse:request.mode==="search",now});
  const usage={firstPassCalls:0,deepChecks:0,draftCalls:0,finalChecks:0};
  const result={mode:request.mode,sources:intake.sources ?? {},perPlatform:proposed.perPlatform,
    supplemental:proposed.supplementCount,firstPassCount:proposed.shortlist.length,
    missingCount:request.mode==="search"?MAX_FIRST_PASS-proposed.shortlist.length:0,alreadyApplied:proposed.excluded.filter(x=>x.reason==="이미 지원").length,
    deferredCount:proposed.deferred.length,duplicateCount:proposed.duplicateLinks.length,items:[],catalog:[],confirmedClosed:proposed.confirmedClosed,reusedCount:proposed.shortlist.filter(x=>x.previouslySeen).length,usage};
  progress("intake_ready",proposed.shortlist.length);
  if (!proposed.shortlist.length) return result;
  let queue=proposed.shortlist;
  if(request.mode==="search"){
    progress("screen_started",proposed.shortlist.length);
    const out=adapters.reuseScreen
      ? {scores:await adapters.reuseScreen(proposed.shortlist.map(({key})=>({key}))),batches:[]}
      : await screenBatches(proposed.shortlist,[...proof.values()].slice(0,8),adapters.screen);
    usage.firstPassCalls=out.batches.length;
    result.aiUsage=out.batches;
    const scores=new Map(out.scores.map(score=>[score.key,score]));
    result.catalog=proposed.shortlist.map(row=>({key:row.key,url:row.job.url,company:row.job.company,title:row.job.title,
      priority:row.priority,aliases:row.aliases,snapshot:snapshot(row,now),analysis:scores.get(row.key)??null}));
    queue=pickDeep(proposed.shortlist,out.scores);
    progress("screen_complete",queue.length);
  }
  result.reviewQueue=queue.map(x=>x.key);
  for(const [index,item] of queue.entries()){
    const number=index+1;
    const packet=publicPacket(item);
    const output={key:item.key,company:packet.company,title:packet.title,priority:item.priority,url:item.job.url,
      aliases:[...new Set(item.aliases)],
      decision:"hold",draftState:"not_started"};
    result.items.push(output);
    try {
      usage.deepChecks++;
      progress("review_started",number);
      const check=await adapters.review(packet,[...proof.values()]);
      output.decision=safeDecision(check);
      output.reason=typeof check?.reason==="string"?check.reason.slice(0,260):"검증 응답 확인 필요";
      if(output.decision!=="recommend") {
        progress(output.decision==="skip"?"review_skipped":"review_held",number);
        continue;
      }
      const evidenceForDraft=selectEvidence(check.evidenceIds,proof);
      if(check.mandatoryFit!=="yes"||!evidenceForDraft){output.decision="hold";output.reason="필수 조건 또는 근거 미확인";progress("review_held",number);continue;}
      progress("review_recommended",number);
      usage.draftCalls++;
      progress("draft_started",number);
      const proposal=await adapters.draft(packet,evidenceForDraft);
      const text=typeof proposal?.text==="string"?proposal.text.trim():"";
      if(!text||text.length>1400){output.draftState="blocked";progress("draft_blocked",number);continue;}
      usage.finalChecks++;
      progress("final_started",number);
      const final=await adapters.finalCheck({job:packet,draft:text},evidenceForDraft);
      if(final?.approved!==true || (Array.isArray(final?.issues)&&final.issues.length)){
        output.draftState="blocked";
        progress("draft_blocked",number);
        continue;
      }
      output.draftState="verified";
      output.draft=text;
      progress("draft_verified",number);
    } catch {
      output.decision="hold";
      output.draftState="blocked";
      output.reason="단계 실행 실패. 자동 재시도하지 않음.";
      progress("item_error",number);
    }
  }
  return result;
}

export function telegramSummary(result, id) {
  const lines=["공고 검토 결과 ("+id+")","1차 대상 "+result.firstPassCount+"건 · 심층 "+result.items.length+"건"];
  if(result.alreadyApplied) lines.push("이미 지원한 공고 "+result.alreadyApplied+"건 제외");
  if(result.missingCount) lines.push("부족한 "+result.missingCount+"건은 억지로 채우지 않았어요.");
  if(result.reusedCount) lines.push("이전 회차 후보 "+result.reusedCount+"건 재비교");
  const shown=result.mode==="search"?result.items.filter(item=>item.decision==="recommend"):result.items;
  const stopped=result.items.length-shown.length;
  if(stopped)lines.push("심층 보류·제외 "+stopped+"건은 신규 추천에서 빼뒀어요.");
  for(const item of shown.slice(0,MAX_DEEP)) {
    const label={"recommend":"지원 추천","hold":"보류","skip":"제외"}[item.decision];
    lines.push(label+" · "+item.company.replace(/\s+/g," ").slice(0,60)+" "+item.title.replace(/\s+/g," ").slice(0,100));
    if(item.notionUrl) lines.push(item.notionUrl);
    else if(ref(item.url)) lines.push(item.url);
  }
  if(result.mode==="link"&&!result.firstPassCount) lines.push("등록된 원문에서 확인하지 못했거나 이미 기록한 공고예요.");
  const done=result.items.filter(x=>x.draftState==="verified").length;
  if(done) lines.push("검증 통과한 초안 "+done+"건은 개인 저장소에만 남겼어요.");
  return lines.join("\n");
}
