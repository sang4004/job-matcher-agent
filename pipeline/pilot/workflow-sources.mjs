import { collectSaramin } from "./saramin-provider.mjs";
import { ref } from "./ranked-intake.mjs";

function reviewedIndex(rows,currentTime){
  const result=new Map();
  for(const x of rows.slice(0,100)){
    const id=ref(x?.url);
    if(!id||!x.company||!x.title)continue;
    // No guessing role, size, active status, or eligibility from the title alone.
    const age=currentTime-Date.parse(x.checkedAt??"");
    const fresh=Number.isFinite(age)&&age>=0&&age<=72*60*60*1000;
    result.set(id.key,{...x,status:x.status==="open"&&!fresh?"unknown":x.status});
  }
  return result;
}
export async function greenhouseBoard({board,company,enabled=false,request=fetch}){
  if(!enabled||!/^[-a-z0-9_]{1,48}$/.test(board??"")||typeof company!=="string"||!company.trim()){
    return {state:"not_configured",jobs:[]};
  }
  const url="https://boards-api.greenhouse.io/v1/boards/"+board+"/jobs";
  try{
    const res=await request(url,{headers:{accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(10_000)});
    if(!res.ok)return {state:"source_error",statusCode:res.status,jobs:[]};
    const json=await res.json();
    if(!Array.isArray(json.jobs))return {state:"invalid_feed",jobs:[]};
    return {state:"ok",jobs:json.jobs.slice(0,40).flatMap(j=>{
      // Keep the provider's own canonical job-board URLs, not arbitrary redirected links.
      const h=ref(j?.absolute_url);
      if(!h?.key.startsWith("company:greenhouse:"+board+":")||typeof j.title!=="string")return [];
      return [{company,title:j.title.slice(0,180),url:j.absolute_url,location:String(j.location?.name??"").slice(0,120),
        status:"open",roleVerified:false,size:null}];
    })};
  }catch{return {state:"unavailable",jobs:[]};}
}
export function createSources(config={}, deps={}){
  const index=reviewedIndex(Array.isArray(config.reviewedListings)?config.reviewedListings:[],deps.now??Date.now());
  const request=deps.request??fetch;
  const lookup=async (url)=>{const key=ref(url)?.key;return index.has(key)?[index.get(key)]:[];};
  return {lookup, async collect(){
    const sourceStates={wanted:"manual_review_only",jobkorea:"awaiting_approved_feed",saramin:"not_configured",
      remember:"awaiting_approved_feed",groupby:"manual_review_only",company:"manual_review_only",zighang:"discovery_only"};
    const rows=[...index.values()];
    const enrich = (j) => {
      const prior = index.get(ref(j.url)?.key);
      if (!prior) return j;
      // Direct source's status overwrites older manual status, but won't erase reviewed facts.
      return {...j,...prior,status:j.status};
    };
    const byKey = new Map(rows.map(j=>[ref(j.url)?.key,j]));
    const swap = (jobs) => { for(const j of jobs){const key=ref(j.url)?.key;if(key)byKey.set(key,enrich(j));} };
    if(config.saramin?.approved&&deps.saraminKey){
      const result=await collectSaramin({key:deps.saraminKey,approved:true,keyword:config.saramin.keyword,request});
      sourceStates.saramin=result.state;
      swap(result.jobs);
    }
    for(const b of (config.companyBoards??[]).slice(0,4)){
      const result=await greenhouseBoard({...b,request});
      sourceStates["company:"+b.board]=result.state;
      swap(result.jobs);
    }
    return {jobs:[...byKey.values()],sources:sourceStates};
  }};
}
