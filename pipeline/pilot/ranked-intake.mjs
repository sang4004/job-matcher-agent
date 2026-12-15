export const PLATFORMS = ["wanted", "jobkorea", "saramin", "remember"];
export const MAX_FIRST_PASS = 40;
export const MAX_PER_PLATFORM = 10;
export const MAX_DEEP = 4;

const norm = (v) => typeof v === "string" ? v.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "") : "";
const company = (v) => norm(String(v ?? "").normalize("NFKC").replace(/\(주\)|주식회사/gu, ""));
export function ref(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
    const h = u.hostname.toLowerCase(), path = u.pathname.toLowerCase().replace(/\/$/, "");
    let platform, id;
    if (["www.wanted.co.kr", "recruit.wanted.co.kr"].includes(h)) [platform,id] = ["wanted", path.match(/^\/wd\/(\d+)$/)?.[1]];
    if (["www.jobkorea.co.kr", "m.jobkorea.co.kr"].includes(h)) [platform,id] = ["jobkorea", path.match(/^\/recruit\/gi_read\/(\d+)$/)?.[1]];
    if (["www.saramin.co.kr", "m.saramin.co.kr"].includes(h))
      [platform,id] = ["saramin", /\/(?:job-search\/view|recruit\/view|relay\/view)$/.test(path) ? u.searchParams.get("rec_idx") : null];
    if (h === "career.rememberapp.co.kr") [platform,id] = ["remember", path.match(/^\/job\/posting\/(\d+)$/)?.[1]];
    if (h === "careers.daangn.com") [platform,id] = ["company", path.match(/^\/jobs\/role\/(\d+)$/)?.[1]];
    if (["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(h)) [platform,id] = ["company", path.match(/^\/[a-z0-9_-]+\/jobs\/(\d+)$/)?.[1]];
    if (["groupby.kr", "www.groupby.kr"].includes(h)) [platform,id] = ["groupby", path.match(/^\/positions\/(\d+)$/)?.[1]];
    return platform && /^\d{1,15}$/.test(id ?? "") ? { platform, key: platform + ":" + (platform === "company" ? (h === "careers.daangn.com" ? "daangn:" : "greenhouse:" + path.split("/")[1] + ":") : "") + id } : null;
  } catch { return null; }
}
function publicHttps(value) {
  try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password && !u.port; }
  catch { return false; }
}
export function priority(job) {
  if (job.exception === true) return { label: "기존 예외", rank: 4, eligible: false };
  const size = job.size;
  if (!size || size.verified !== true || !publicHttps(size.sourceUrl) ||
      !Number.isInteger(size.min) || (size.max !== null && !Number.isInteger(size.max)) || size.min < 1 || (size.max !== null && size.max < size.min) ||
      job.roleVerified !== true || !publicHttps(job.roleSourceUrl) || !["product", "fde"].includes(job.role)) {
    return { label: "확인 필요", eligible: false };
  }
  if (size.min >= 50 && job.role === "product") return { label: "1순위", rank: 1, eligible: true };
  if (size.min >= 50 && job.role === "fde") return { label: "2순위", rank: 2, eligible: true };
  if (size.min >= 30 && size.max !== null && size.max <= 49 && job.role === "product") return { label: "3순위", rank: 3, eligible: true };
  const upper = size.max ?? Infinity;
  const crosses = size.min < 50 && upper >= 50 || job.role === "product" && size.min < 30 && upper >= 30;
  return { label: crosses ? "확인 필요" : "조건 제외", eligible: false };
}
const fingerprint = (x) => {
  const c = company(x.company), t = norm(x.title);
  return c && t ? c + ":" + t : null;
};
const corroboration = (a,b) => {
  const al=norm(a.location), bl=norm(b.location), ar=norm(a.seniority), br=norm(b.seniority);
  return Boolean(al && bl && al === bl && ar && br && ar === br);
};
const references = (j) => [...new Set([j.url, ...(j.aliases ?? [])].map(ref).filter(Boolean).map(r => r.key))];
const CLOSED = new Set(["지원 완료","접수","면접 진행","합격","불합격","응답 대기"]);
const MANUAL_END = new Set(["지원 예정","지원 검토 중","보류","제외"]);
export const FRESH_FOR = 72*60*60*1000;
function canReconsider(row) {
  const pool=row?.pool;
  const key=ref(row.url)?.key;
  return Boolean(key && pool?.snapshot?.status==="open" && !pool.recommendedOn && !pool.pendingRun &&
    !CLOSED.has(row.status) && !MANUAL_END.has(row.status) &&
    !["hold","skip"].includes(pool.review) && ref(pool.snapshot.url)?.key===key);
}
function freshSnapshot(row,now) {
  const age=now-Date.parse(row.pool.snapshot.checkedAt??"");
  return age>=0 && age<=FRESH_FOR;
}
export function plan({ jobs, history, supplemental = false, reuse = false, now = Date.now() }) {
  if (!Array.isArray(jobs) || !Array.isArray(history)) throw new TypeError("jobs and history arrays required");
  const perPlatform = Object.fromEntries(PLATFORMS.map(x=>[x,0]));
  const supplementCount = { company: 0, groupby: 0 };
  const deferred = [], excluded = [], duplicateLinks = [], shortlist = [], linked = [], eligible = [];
  const known = history.map(job => ({
    job, fp:fingerprint(job), ids:new Set([...references(job), ...(job.keys ?? [])]), reusable:reuse&&canReconsider(job),
  }));
  const fetchedKeys=new Set(jobs.flatMap(references));
  const knownClosed=new Set(jobs.filter(j=>j.status==="closed").flatMap(references));
  const fetchedTitles=new Set(jobs.map(fingerprint).filter(Boolean));
  const carry=known.filter(k=>k.reusable&&freshSnapshot(k.job,now)&&!fetchedTitles.has(k.fp)&&![...k.ids].some(id=>fetchedKeys.has(id)))
    .map(k=>({...k.job.pool.snapshot,aliases:[...(k.job.aliases??[]),...(k.job.pool.snapshot.aliases??[])],carry:true}));
  const incoming = [...jobs,...carry].map((j,i) => ({j, source:ref(j.url), p:priority(j), i}));
  incoming.sort((a,b) => ((a.p.rank ?? 9) - (b.p.rank ?? 9)) || a.i - b.i);
  for (const item of incoming) {
    const { j, source, p } = item;
    const fp = fingerprint(j);
    if (!source || !(PLATFORMS.includes(source.platform) || supplemental && ["company","groupby"].includes(source.platform)) || !fp) {deferred.push({job:j,reason:"출처 또는 공고 식별 확인 필요"});continue;}
    const ids = references(j);
    if(j.status==="closed" || ids.some(id=>knownClosed.has(id))) {excluded.push({job:j,reason:"마감 또는 필수 조건 미충족"});continue;}
    const exact = known.find(k => ids.some(id => k.ids.has(id)));
    if (exact && !exact.reusable) {
      excluded.push({job:j,reason:CLOSED.has(exact.job.status) ? "이미 지원" : "기존 기록"});
      continue;
    }
    const sameTitle = known.filter(k=>!k.reusable && k.fp === fp);
    const supported = sameTitle.find(k=>corroboration(k.job,j));
    if (supported || sameTitle.some(k=>CLOSED.has(k.job.status))) {
      deferred.push({job:j,reason:"기존 공고와 동일 가능성 확인 필요"});
      continue;
    }
    const exactPeer = linked.find(x=>ids.some(id=>x.ids.has(id)));
    const peers = linked.filter(x=>x.fp === fp);
    const peer = exactPeer ?? peers.find(x=>corroboration(x.job,j));
    if (peer) {
      for (const id of ids) peer.ids.add(id);
      duplicateLinks.push({url:j.url, into:peer.job.url});
      // Keep all corroborated platform identifiers for subsequent runs.
      peer.links.push(j.url,...(j.aliases??[]));
      continue;
    }
    if (peers.length) {deferred.push({job:j,reason:"같은 회사·직무의 별도 공고인지 확인 필요"});continue;}
    if (j.status === "closed" || j.mandatoryFit === "no") {excluded.push({job:j,reason:"마감 또는 필수 조건 미충족"});continue;}
    if (j.status !== "open" || !p.eligible) {deferred.push({job:j,reason:!p.eligible ? p.label : "모집 상태 또는 필수 조건 확인 필요"});continue;}
    const links=[...(j.aliases??[]),...(exact?.job.aliases??[])];
    linked.push({job:j,fp,ids:new Set(ids),links});
    eligible.push({ key:source.key, platform:source.platform, priority:p.label, rank:p.rank, job:j,
      existing:exact?.job ?? null,
      previouslySeen:Boolean(exact?.reusable || j.carry === true), aliases:links });
  }
  for (const platform of PLATFORMS) {
    const all=eligible.filter(row=>row.platform===platform);
    for(const rank of [1,2,3]) {
      const current=all.filter(row=>row.rank===rank&&!row.job.carry);
      const carry=all.filter(row=>row.rank===rank&&row.job.carry);
      // Alternate equal-priority carried and fresh records; neither category is crowded out by arrival order.
      for(let i=0;i<Math.max(current.length,carry.length);i++){
        for(const row of [current[i],carry[i]]) {
          if(!row||perPlatform[platform]>=MAX_PER_PLATFORM||shortlist.length>=MAX_FIRST_PASS)continue;
          perPlatform[platform]++;
          shortlist.push(row);
        }
      }
    }
  }
  for (const row of eligible.filter(x => !PLATFORMS.includes(x.platform))) {
    if (shortlist.length >= MAX_FIRST_PASS) break;
    if(supplementCount[row.platform]>=MAX_PER_PLATFORM)continue;
    supplementCount[row.platform]++;
    shortlist.push(row);
  }
  shortlist.sort((a,b)=>a.rank-b.rank);
  return {shortlist, perPlatform, supplementCount, excluded, deferred, duplicateLinks, deepLimit:MAX_DEEP, confirmedClosed:[...knownClosed]};
}

export function pickDeep(shortlist, scores) {
  const byKey = new Map();
  for (const x of scores) {
    if (typeof x.key !== "string" || !Number.isFinite(x.score) || x.score<0 || x.score>100 || byKey.has(x.key)) continue;
    if (x.mandatoryFit === "yes") byKey.set(x.key,x.score);
  }
  return shortlist.filter(j=>byKey.has(j.key)).sort((a,b)=>
    a.rank-b.rank || byKey.get(b.key)-byKey.get(a.key) || a.key.localeCompare(b.key)).slice(0,MAX_DEEP);
}
