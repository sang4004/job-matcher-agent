import { readFile } from "node:fs/promises";
import { plan, pickDeep } from "./ranked-intake.mjs";

if (process.argv.length!==3) {
  console.error("Usage: node pipeline/pilot/rank-dry-run.mjs <local-intake.json>");
  process.exit(2);
}
const data=JSON.parse(await readFile(process.argv[2],"utf8"));
const output=plan(data);
const deep=Array.isArray(data.firstPassScores) ? pickDeep(output.shortlist,data.firstPassScores) : [];
console.log(JSON.stringify({
  dryRun:true, perPlatform:output.perPlatform,
  shortlist:output.shortlist.map(x=>({ key:x.key,priority:x.priority,company:x.job.company,title:x.job.title,url:x.job.url })),
  deep:deep.map(x=>x.key), deepLimit:output.deepLimit,
  excluded:output.excluded.map(x=>({url:x.job.url,reason:x.reason})),
  deferred:output.deferred.map(x=>({url:x.job.url,reason:x.reason})),
  duplicateLinks:output.duplicateLinks,
},null,2));
