import { coordinate, chargedUsage } from "./core.mjs";

export async function fixtureRun(mode) {
  const jobs = Array.from({ length: 7 }, (_, i) => ({
    id: "sample_" + i, site: "wanted", company: "가상 기업 " + i,
    title: "테스트용 Product Engineer", url: "https://www.wanted.co.kr/wd/" + (999990 + i),
    experience: "3~8년",
  }));
  const usage = [];
  const call = (model) => usage.push({ model, input: 100, output: 20, usageKnown: true });
  const result = await coordinate({
    collect: async () => mode === "empty" ? [] : jobs,
    screen: async (pool) => { call("fixture"); return pool.map((j) => ({ jobId: j.id })); },
    verify: async (job) => mode === "hold" || job.id === "sample_0" ? "unknown" : "open",
    analyze: async (job) => {
      call("fixture");
      return { decision: "recommend", score: job.id === "sample_2" ? 95 : 80,
        reason: "가상 React 제품 운영 경험과 일치", checks: "테스트 자료만 사용" };
    },
    draft: async () => { call("fixture"); return "가상 프로젝트에서 운영 피드백을 반영해 공통 UI를 개선했습니다."; },
  });
  return { ...result, usage: chargedUsage(usage, { fixture: { input: 0, output: 0 } }) };
}
