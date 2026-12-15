import { mkdir, writeFile } from "node:fs/promises";

if (process.env.VERCEL !== "1" || process.env.VERCEL_ENV !== "preview" ||
    process.env.VERCEL_GIT_COMMIT_REF !== "pilot/vercel-gemini-one-job") {
  console.error("[gemini-one-job] refused: this build is not the dedicated Preview branch");
  process.exit(1);
}

const key = process.env.GEMINI_API_KEY?.trim();
if (!key) {
  console.error("[gemini-one-job] stopped: key absent; no generation request");
  process.exit(1);
}

// One current public vacancy and a deliberately fictional applicant. No user documents or profile.
const sample = {
  source: "https://www.rndcircle.io/recruiting",
  position: "디써클 Product Engineer (Frontend Focus)",
  vacancy: "공개 채용 페이지에 표시된 경력 범위 1~10년, 상시 채용. React·TypeScript 기반 제품 개발·운영, 공통 UI, 테스트 자동화·AI 코드 검증, 필요시 API·DB, 출시 후 지표와 개선을 담당하는 역할.",
  fictionalApplicant: "테스트용 지원자: React/TypeScript 5년, 제품 UI 및 API 개발 경험. 지표·실험 운영 경험은 미확인.",
};
const request = {
  systemInstruction: {parts: [{text: "한 채용공고와 가상 지원자를 비교한다. 공개된 요건과 제공한 경험만 고려한다. 결과는 recommend, hold, skip 중 하나. 불명확한 필수 조건은 hold로 처리한다. 지원하거나 온라인 작업을 하지 않는다."}]},
  contents: [{role:"user", parts:[{text:JSON.stringify(sample)}]}],
  generationConfig: {
    maxOutputTokens: 1024,
    thinkingConfig: {thinkingLevel:"LOW"},
    temperature: 0.2,
    responseMimeType: "application/json",
    responseJsonSchema: {
      type:"object", properties:{decision:{type:"string",enum:["recommend","hold","skip"]}},
      required:["decision"],
    },
  },
};

try {
  // A single request, no automatic retry or batch/loop. Never print this request or the response body.
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent", {
    method:"POST", redirect:"error", signal:AbortSignal.timeout(22000),
    headers:{"x-goog-api-key":key,"content-type":"application/json"},
    body:JSON.stringify(request),
  });
  if (!res.ok) {
    console.error("[gemini-one-job] request stopped (HTTP " + res.status + "); do not retry automatically");
    process.exit(1);
  }
  const result = await res.json();
  const count = (x) => Number.isSafeInteger(x) && x >= 0 ? x : null;
  const meta = result.usageMetadata ?? {};
  const input = count(meta.promptTokenCount);
  const candidate = count(meta.candidatesTokenCount);
  const thoughts = count(meta.thoughtsTokenCount ?? 0);
  const totalOutput = candidate === null || thoughts === null ? null : candidate + thoughts;
  if (input !== null && totalOutput !== null) {
    const intro = Date.now() < Date.UTC(2027,0,1);
    const estimatedUsd = ((input * (intro ? 0.75 : 1.50) + totalOutput * (intro ? 3.75 : 7.50))/1e6).toFixed(6);
    console.log("[gemini-one-job] input=" + input + " output_with_thinking=" + totalOutput + " estimated_usd=" + estimatedUsd);
  } else {
    console.log("[gemini-one-job] usage counts unavailable");
  }
  const reply = result.candidates?.[0];
  if (reply?.finishReason !== "STOP") throw new Error("Incomplete result");
  const text = reply.content?.parts?.filter(p => !p.thought).map(p => p.text ?? "").join("") ?? "";
  const decision = JSON.parse(text).decision;
  if (!["recommend","hold","skip"].includes(decision)) throw new Error("Invalid result");
  console.log("[gemini-one-job] decision=" + decision + "; one generation; fictional applicant");
  await mkdir("preview-smoke-output", {recursive:true});
  await writeFile("preview-smoke-output/index.html",'<!doctype html><meta charset="utf-8"><title>One job pilot</title><p>One-job Preview check completed.</p>\n');
} catch {
  console.error("[gemini-one-job] result unavailable; do not retry without reviewing the build logs");
  process.exit(1);
}
