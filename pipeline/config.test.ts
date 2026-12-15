import assert from "node:assert/strict";
import { test } from "node:test";
import { validatePipelineEnv } from "./config";

test("reports every missing or whitespace-only setting without showing configured values", () => {
  assert.throws(
    () => validatePipelineEnv({ DATABASE_URL: "", GEMINI_API_KEY: "test-credential-never-print", SCREENER_MODEL: "  " }),
    (error) => error instanceof Error
      && error.message.includes("DATABASE_URL, SCREENER_MODEL, ANALYZER_MODEL")
      && !error.message.includes("test-credential-never-print")
      && !error.message.includes("GEMINI_API_KEY"),
  );
});

test("collect-only flags do not bypass full analysis configuration", () => {
  assert.throws(() => validatePipelineEnv({ COLLECT_SITES: "none" }), /DATABASE_URL, GEMINI_API_KEY, SCREENER_MODEL, ANALYZER_MODEL/);
});

test("accepts explicit models without a silent default", () => {
  assert.doesNotThrow(() => validatePipelineEnv({
    DATABASE_URL: "fake-db-value",
    GEMINI_API_KEY: "fake-key",
    SCREENER_MODEL: "configured-screener",
    ANALYZER_MODEL: "configured-analyzer",
  }));
});
