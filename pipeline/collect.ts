/**
 * 로컬에서 특정 사이트만 수집해 DB(raw_jobs)에 넣는다.
 * 예) 잡코리아가 Actions에서 막힐 때:  npm run collect -- jobkorea
 * 기존 수집분을 분석하려면: COLLECT_SITES=none npm run pipeline -- --include-recent
 */
import "dotenv/config";
import { getSettings } from "../lib/db/client";
import { collect, parseSites } from "./collectors";

async function main() {
  const sites = parseSites(process.argv.slice(2).join(",") || undefined);
  const { search } = await getSettings();
  const windowDays = Number(process.env.RAW_JOB_WINDOW_DAYS || 7);
  console.log(`📥 수집 대상: ${sites.join(", ")}`);
  const { collected, errors } = await collect(sites, search, windowDays);
  console.log("결과:", { collected, errors });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
