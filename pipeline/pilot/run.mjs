import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fixtureRun } from "./fixture.mjs";

async function live(previousIds) {
  // Do not load .env, import production pipeline, or use production credentials implicitly.
  const { runLive } = await import("./live.ts");
  return runLive(previousIds);
}

const command = process.argv[2];
const mode = process.argv[3] ?? "ok";
const id = randomUUID();
const dir = resolve(process.env.PILOT_RESULTS_DIR || ".pilot-runs");
let lock;
let lockPath;
let response;
let stage = "failed";
try {
  if (!["--fixture", "--live"].includes(command)) throw new Error("mode");
  if (command === "--live" && process.env.PILOT_ENABLE_PAID !== "1") throw new Error("disabled");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (command === "--live") {
    lockPath = join(dir, "live.lock");
    try { lock = await open(lockPath, "wx", 0o600); }
    catch (error) { if (error.code === "EEXIST") stage = "busy"; throw error; }
    await lock.writeFile(String(process.pid));
  }
  const historyPath = join(dir, "seen.json");
  let previous = [];
  if (command === "--live") {
    try {
      const saved = JSON.parse(await readFile(historyPath, "utf8"));
      if (!Array.isArray(saved) || saved.some((id) => typeof id !== "string" || !/^wanted_\d+$/.test(id))) {
        throw new Error("Invalid pilot history");
      }
      previous = saved.slice(-500);
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  const result = command === "--fixture" ? await fixtureRun(mode) : await live(previous);
  response = { runId: id, fixture: command === "--fixture", ...result };
  // Private local artifacts only; Telegram adapter emits a separate summary, never draft content.
  const resultPath = join(dir, id + ".json");
  const tempPath = resultPath + ".tmp";
  await writeFile(tempPath, JSON.stringify(response, null, 2), { encoding: "utf8", mode: 0o600, flag: "wx" });
  await rename(tempPath, resultPath);
  if (command === "--live" && result.status === "complete") {
    const found = result.candidates.filter((c) => c.decision === "recommend").map((c) => c.job.id);
    const tempHistory = join(dir, id + ".seen.tmp");
    await writeFile(tempHistory, JSON.stringify([...new Set([...previous, ...found])].slice(-500)),
      { encoding: "utf8", mode: 0o600, flag: "wx" });
    await rename(tempHistory, historyPath);
  }
  if (result.status === "failed") process.exitCode = 1;
} catch {
  response = { runId: id, fixture: command === "--fixture", status: stage, candidates: [], draft: null };
  process.exitCode = 1;
} finally {
  if (lock) {
    await lock.close();
    await unlink(lockPath);
  }
}
process.stdout.write(JSON.stringify(response) + "\n");
