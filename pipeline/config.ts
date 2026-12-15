const REQUIRED_ENV = [
  "DATABASE_URL",
  "GEMINI_API_KEY",
  "SCREENER_MODEL",
  "ANALYZER_MODEL",
] as const;

export function validatePipelineEnv(env: Readonly<Record<string, string | undefined>>): void {
  const missing = REQUIRED_ENV.filter((name) => !env[name]?.trim());
  if (missing.length) {
    throw new Error(`실행 설정 누락: ${missing.join(", ")}. 필수 환경변수를 설정한 뒤 다시 실행하세요.`);
  }
}
