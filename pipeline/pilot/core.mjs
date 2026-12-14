// Pure coordinator: no DB, browser, model, or Telegram access.
export const MAX_DEEP = 3;
export const MAX_POOL = 20;
export const MAX_CALLS = 1 + MAX_DEEP + 1;

export function wantedUrl(value) {
  try {
    const u = new URL(value);
    if (u.origin !== "https://www.wanted.co.kr" || u.username || u.password ||
        !/^\/wd\/\d+$/.test(u.pathname)) return null;
    return u.origin + u.pathname;
  } catch { return null; }
}

export function eligibility(text, applyVisible, titleVisible) {
  if (!titleVisible) return "unknown";
  if (/마감된 공고|채용 마감|채용이 마감되었|지원이 종료|모집 종료/.test(text)) return "closed";
  if (!applyVisible) return "unknown";
  if (/마감일\s*상시채용/.test(text)) return "open";
  const match = text.match(/마감일\s*(20\d{2})[.\-/]\s*(\d{1,2})[.\-/]\s*(\d{1,2})/);
  if (!match) return "unknown";
  const [, y, m, d] = match;
  const now = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date());
  const day = [y, m.padStart(2, "0"), d.padStart(2, "0")].join("-");
  const parsed = new Date(day + "T12:00:00+09:00");
  if (!Number.isFinite(+parsed) || new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(parsed) !== day) return "unknown";
  return day >= now ? "open" : "closed";
}

export function chargedUsage(items, rates) {
  let estimate = 0;
  let known = true;
  let input = 0;
  let output = 0;
  for (const item of items) {
    const rate = rates[item.model];
    if (!item.usageKnown || !rate ||
        !Number.isFinite(rate.input) || rate.input < 0 || !Number.isFinite(rate.output) || rate.output < 0) known = false;
    input += item.input;
    output += item.output;
    if (rate) estimate += (item.input * rate.input + item.output * rate.output) / 1e6;
  }
  return { calls: items.length, input, output, estimatedUsd: known ? Math.round(estimate * 1e6) / 1e6 : null };
}

export async function coordinate(adapters) {
  const jobs = new Map();
  for (const job of (await adapters.collect()).slice(0, MAX_POOL)) {
    const url = wantedUrl(job.url);
    if (url && !jobs.has(url)) jobs.set(url, { ...job, url });
  }
  if (!jobs.size) return { status: "empty", candidates: [], draft: null, failures: 0 };
  const picks = await adapters.screen([...jobs.values()]);
  const candidates = [];
  const unique = new Set();
  let failures = 0;
  for (const pick of picks) {
    const url = [...jobs.keys()].find((u) => jobs.get(u).id === pick.jobId);
    if (!url || unique.has(url)) continue;
    unique.add(url);
    if (unique.size > MAX_DEEP) break;
    const job = jobs.get(url);
    const verification = await adapters.verify(job).catch(() => "unknown");
    if (verification !== "open") {
      candidates.push({ job, verification, decision: "hold", detail: null });
      continue;
    }
    try {
      const detail = await adapters.analyze(job, pick);
      candidates.push({ job, verification, decision: detail.decision, detail });
    } catch {
      failures++;
      candidates.push({ job, verification, decision: "hold", detail: null });
    }
  }
  candidates.sort((a, b) => (b.decision === "recommend") - (a.decision === "recommend") ||
    (b.detail?.score ?? -1) - (a.detail?.score ?? -1));
  const first = candidates.find((c) => c.decision === "recommend");
  let draft = null;
  if (first) {
    try {
      const text = await adapters.draft(first.job, first.detail);
      if (text?.trim()) draft = { jobId: first.job.id, text };
    } catch { failures++; }
  }
  return { status: candidates.length ? "complete" : "no_match", candidates, draft, failures };
}
