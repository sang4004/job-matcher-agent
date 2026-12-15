import { mkdir, writeFile } from "node:fs/promises";

const EXPECTED = "pilot/vercel-gemini-preview-check";
if (process.env.VERCEL !== "1" ||
    process.env.VERCEL_ENV !== "preview" ||
    process.env.VERCEL_GIT_COMMIT_REF !== EXPECTED) {
  console.error("[gemini-preview] refused: expected the dedicated Vercel Preview branch");
  process.exit(1);
}

const key = process.env.GEMINI_API_KEY?.trim();
if (!key) {
  console.error("[gemini-preview] key absent");
  process.exit(1);
}
console.log("[gemini-preview] key present");

// Read one model's metadata only. No generation, job input, DB, or account settings.
try {
  const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash";
  const result = await fetch(endpoint, {
    headers: { "x-goog-api-key": key, accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!result.ok) {
    console.error("[gemini-preview] metadata checks failed (HTTP " + result.status + ")");
    process.exit(1);
  }
} catch {
  console.error("[gemini-preview] metadata check unavailable; no generation attempted");
  process.exit(1);
}

await mkdir("preview-smoke-output", { recursive: true });
await writeFile("preview-smoke-output/index.html",
  '<!doctype html><html lang="en"><meta charset="utf-8"><title>Preview smoke build</title><p>Preview smoke build finished.</p></html>\n');
console.log("[gemini-preview] model metadata OK; no generation requested");
