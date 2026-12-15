import { neon } from "@neondatabase/serverless";
import { FRESH_FOR, MAX_DEEP, plan, ref } from "./ranked-intake.mjs";

const MATCH_SITES = new Set(["wanted","saramin","jobkorea"]);
const cap = (value, n) => typeof value === "string" ? value.trim().slice(0,n) : "";
const time = value => new Date(value ?? "").getTime();
const fresh = (value, now) => { const age=now-time(value); return age>=0 && age<=FRESH_FOR; };
const validScore = score => typeof score==="number" && Number.isFinite(score) && score>=0 && score<=100;

export function jobMatchSql(connectionString) {
  try {
    const u=new URL(connectionString);
    if(!["postgres:","postgresql:"].includes(u.protocol)||!u.hostname.endsWith(".neon.tech")||
      !u.username||!u.password||!/^\/[a-zA-Z0-9_-]+$/.test(u.pathname)||u.hash||
      u.searchParams.get("sslmode")!=="require") throw Error();
    return neon(connectionString);
  } catch { throw Error("job_match_readonly_missing"); }
}

// Query only a separately granted restricted view, never the dashboard session or its DB password.
export async function readJobMatch(sql) {
  if(!sql) throw new Error("job_match_readonly_missing");
  try {
    return await sql`
      SELECT site, company, title, url, location, experience, screen_score, created_at, run_started_at, run_finished_at
      FROM job_bot_read.latest_recommendations
      ORDER BY rank
      LIMIT 40
    `;
  } catch {
    throw new Error("job_match_readonly_unavailable");
  }
}

// Source freshness, headcount, role and mandatory conditions are independent of old model scores.
export function prepareJobMatchHandoff({rows, reviewed=[], history=[], now=Date.now()}) {
  if(!Array.isArray(rows)||!Array.isArray(reviewed)||!Array.isArray(history)) throw new TypeError("invalid handoff input");
  const evidence=new Map();
  for(const x of reviewed.slice(0,120)) {
    const key=ref(x?.url)?.key;
    if(key&&fresh(x.checkedAt,now)&&["open","closed"].includes(x.status)) {
      const old=evidence.get(key);
      if(!old||time(x.checkedAt)>time(old.checkedAt)||(time(x.checkedAt)===time(old.checkedAt)&&x.status==="closed")) evidence.set(key,x);
    }
  }
  const imported=new Set(), jobs=[], scores=new Map();
  let rejected=0, queuedForReview=0;
  for(const row of rows.slice(0,40)) {
    const link=ref(row?.url);
    const company=cap(row?.company,120), title=cap(row?.title,180);
    if(!link||!MATCH_SITES.has(link.platform)||row?.site!==link.platform||!company||!title||
      !fresh(row.created_at,now)||!fresh(row.run_finished_at,now)||!Number.isFinite(time(row.run_started_at))||
      time(row.created_at)<time(row.run_started_at)||time(row.run_finished_at)<time(row.run_started_at)||
      imported.has(link.key)) { rejected++; continue; }
    imported.add(link.key);
    const checked=evidence.get(link.key);
    if(!checked||!validScore(row.screen_score)||!["yes","no"].includes(checked.mandatoryFit)) queuedForReview++;
    jobs.push({...checked,company,title,url:row.url,location:cap(checked?.location??row.location,120),
      seniority:cap(checked?.seniority??row.experience,120),status:checked?.status??"unknown"});
    if(checked?.status==="open"&&checked.mandatoryFit==="yes"&&validScore(row.screen_score)) {
      scores.set(link.key,row.screen_score);
    }
  }
  // Remember supplement explicitly reviewed by the user/Dot in visible browser, no crawler or cookie import.
  for(const checked of evidence.values()) {
    const link=ref(checked.url);
    if(link?.platform!=="remember"||imported.has(link.key)||!cap(checked.company,120)||!cap(checked.title,180)) continue;
    jobs.push(checked);
    if(checked.status==="open"&&checked.mandatoryFit==="yes"&&validScore(checked.manualScore)) scores.set(link.key,checked.manualScore);
    else queuedForReview++;
  }
  const result=plan({jobs,history,now,supplemental:false,reuse:false});
  const selected=result.shortlist.filter(item=>scores.has(item.key))
    .sort((a,b)=>a.rank-b.rank||scores.get(b.key)-scores.get(a.key)||a.key.localeCompare(b.key))
    .slice(0,MAX_DEEP);
  return {selected, jobs, scores, shortlisted:result.shortlist.length, importedCount:imported.size, rejected,
    queuedForReview, deferred:result.deferred.length, duplicateCount:result.duplicateLinks.length,
    alreadyApplied:result.excluded.filter(x=>x.reason==="이미 지원").length, newModelCalls:0};
}

/** Use already-screened Job Match results only. There is no fallback that invokes a paid model. */
export function createJobMatchAdapters({sql, reviewed=[], agents, now=Date.now()}) {
  let current;
  return {
    ...agents,
    async collect() {
      current=prepareJobMatchHandoff({rows:await readJobMatch(sql),reviewed,now});
      return {jobs:current.jobs,sources:{jobMatch:"read_only",remember:"verified_links_only"}};
    },
    async reuseScreen(entries) {
      if(!current)throw Error("job_match_handoff_not_ready");
      return entries.flatMap(({key})=>current.scores.has(key)?
        [{key,score:Math.round(current.scores.get(key)),mandatoryFit:"yes"}]:[]);
    },
    async screen() {
      throw Error("paid_screening_disabled");
    },
  };
}
