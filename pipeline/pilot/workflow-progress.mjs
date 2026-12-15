// Only allowlisted stage codes and integer counts cross the worker boundary; no free text.
export const STAGES = new Set([
 "history_started","collect_started","lookup_started","intake_ready","screen_started","screen_complete",
 "review_started","review_held","review_skipped","review_recommended","draft_started","final_started",
 "draft_blocked","draft_verified","item_error","notion_started","notion_partial","notion_complete",
]);
export function progressFrame(stage,count){
  if(!STAGES.has(stage)||(count!==undefined&&(!Number.isInteger(count)||count<0||count>20)))return null;
  return "JOB_PROGRESS "+JSON.stringify({stage,...(count===undefined?{}:{count})})+"\n";
}
export async function runProgressDemo(progress, write=(m)=>process.stdout.write(m)){
  // Simulated frames only. No workflow, providers, Gemini, Notion, documents or job sites are accessed.
  const entries=[
    ["history_started"],["collect_started"],["intake_ready",3],["screen_started",3],["screen_complete",2],
    ["review_started",1],["review_recommended",1],["draft_started",1],["final_started",1],["draft_verified",1],
    ["review_started",2],["review_held",2],["notion_started",2],["notion_complete",2],
  ];
  for(const e of entries){progress(...e);await new Promise(resolve=>setTimeout(resolve,400));}
  write(JSON.stringify({ok:true,message:"모의 진행 테스트 완료. 실제 API·공고·노션은 호출하지 않았어요."})+"\n");
}
