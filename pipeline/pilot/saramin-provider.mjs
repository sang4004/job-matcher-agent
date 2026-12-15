import { ref } from "./ranked-intake.mjs";

const LIMIT = 25;
export async function collectSaramin({ key, approved = false, keyword, count = 20, request = fetch }) {
  if (approved !== true || typeof key !== "string" || !key.trim()) return {state:"not_configured",jobs:[]};
  if (typeof keyword !== "string" || !keyword.trim() || keyword.length > 120 ||
      !Number.isInteger(count) || count<1 || count>LIMIT) return {state:"invalid_request",jobs:[]};
  const url=new URL("https://oapi.saramin.co.kr/job-search");
  // This API officially requires the key as a query parameter. Never log this URL or exception text.
  url.search = new URLSearchParams({"access-key":key.trim(),keywords:keyword.trim(),
      start:"0",count:String(count),fields:"posting-date,expiration-date"}).toString();
  let res;
  try {
    res=await request(url.toString(),{headers:{accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(12_000)});
  } catch { return {state:"unavailable",jobs:[]}; }
  if (!res.ok) return {state:"source_error",statusCode:res.status,jobs:[]};
  try {
    const json=await res.json();
    if (!Array.isArray(json.jobs?.job)) return {state:"unavailable",jobs:[]};
    const ids=new Set(), jobs=[];
    for(const x of json.jobs.job.slice(0,LIMIT)) {
      const raw= new URL(x?.url ?? "", "https://www.saramin.co.kr");
      if (!["http:","https:"].includes(raw.protocol) || !["www.saramin.co.kr","m.saramin.co.kr"].includes(raw.hostname) ||
          raw.username || raw.password || raw.port) continue;
      raw.protocol="https:";
      const key=ref(raw.href);
      if(key?.platform!=="saramin" || ids.has(key.key)) continue;
      const company=x?.company?.detail?.name, title=x?.position?.title;
      if(typeof company!=="string" || typeof title!=="string" || !company.trim() || !title.trim()) continue;
      const canonical = new URL(raw.pathname,"https://www.saramin.co.kr");
      canonical.searchParams.set("rec_idx",raw.searchParams.get("rec_idx"));
      ids.add(key.key);
      jobs.push({ company:company.trim().slice(0,160),title:title.trim().slice(0,250),url:canonical.href,
        location:String(x.position?.location?.name ?? "").replaceAll("&gt;",">").slice(0,180),
        seniority:String(x.position?.["experience-level"]?.name ?? "").slice(0,120),
        status:[0,"0"].includes(x.active)?"closed":[1,"1"].includes(x.active)?"open":"unknown",
        roleVerified:false, size:null, source:"Saramin Open API" });
    }
    return {state:"ok",jobs};
  } catch { return {state:"unavailable",jobs:[]}; }
}
