import { describe, expect, it } from "vitest";

import { loadAssistanceInputs } from "./assistance-corpus.js";
import {
  PROBE_ARMS,
  PROBE_MAX_INPUT_BYTES,
  PROBE_MAX_OUTPUT_TOKENS,
  probeEstimateUsd,
  probeRequestCount,
  probeScope,
  selectProbeCases,
  summarizeLatencies,
} from "./latency-probe.js";

const { corpus, rubric, prompts } = loadAssistanceInputs();
const cases = selectProbeCases(corpus.value);
const requests = probeRequestCount(PROBE_ARMS, cases);
const estimatedCostUsd = probeEstimateUsd(
  PROBE_ARMS,
  requests,
  PROBE_MAX_INPUT_BYTES,
  PROBE_MAX_OUTPUT_TOKENS,
);

describe("probe arms", () => {
  it("covers both models with and without streaming", () => {
    expect(PROBE_ARMS.map((arm) => [arm.id, arm.model, arm.streaming])).toEqual([
      ["terra-nonstream", "gpt-6.1-terra", false],
      ["terra-stream", "gpt-6.1-terra", true],
      ["luna-nonstream", "gpt-6-luna", false],
      ["luna-stream", "gpt-6-luna", true],
    ]);
  });
});

describe("probe case selection", () => {
  it("takes the first two cases of each assistance capability", () => {
    expect(cases.map((entry) => entry.id)).toEqual([
      "cu-001",
      "cu-002",
      "un-001",
      "un-002",
      "re-001",
      "re-002",
    ]);
  });

  it("never selects a translation case", () => {
    const translationIds = corpus.value.cases
      .filter((entry) => entry.capability === "translation")
      .map((entry) => entry.id);
    expect(cases.some((entry) => translationIds.includes(entry.id))).toBe(false);
  });

  it("requests one call per case and arm", () => {
    expect(requests).toBe(24);
  });
});

describe("probe estimate", () => {
  it("reserves the worst published rate across every arm", () => {
    expect(estimatedCostUsd).toBeCloseTo(0.231168, 6);
  });

  it("refuses a model without a published rate", () => {
    expect(() =>
      probeEstimateUsd(
        [{ id: "unknown", model: "gpt-9-unknown", streaming: false }],
        1,
        PROBE_MAX_INPUT_BYTES,
        PROBE_MAX_OUTPUT_TOKENS,
      ),
    ).toThrow(/no published rate/u);
  });
});

describe("probe scope", () => {
  const scope = probeScope({
    arms: PROBE_ARMS,
    cases,
    corpus: corpus.sha256,
    rubric: rubric.sha256,
    prompts: prompts.sha256,
    requests,
    maxInputBytes: PROBE_MAX_INPUT_BYTES,
    maxOutputTokens: PROBE_MAX_OUTPUT_TOKENS,
    estimatedCostUsd,
  });

  it("pins the mode, arms, cases, frozen inputs, ceilings, and estimate", () => {
    expect(scope).toBe(
      [
        "mode=latency-probe",
        "arms=terra-nonstream,terra-stream,luna-nonstream,luna-stream",
        "models=gpt-6.1-terra,gpt-6.1-terra,gpt-6-luna,gpt-6-luna",
        "cases=cu-001,cu-002,un-001,un-002,re-001,re-002",
        `corpus=${corpus.sha256}`,
        `rubric=${rubric.sha256}`,
        `prompts=${prompts.sha256}`,
        "maxRequests=24",
        "maxInputBytes=16000",
        "maxOutputTokens=1024",
        "estimatedCostUsd=0.231168",
      ].join(";"),
    );
  });
});

describe("latency summary", () => {
  it("reports the median, nearest-rank p95, and maximum", () => {
    expect(summarizeLatencies([400, 100, 300, 200])).toEqual({ median: 250, p95: 400, max: 400 });
  });

  it("reports a single sample as all three values", () => {
    expect(summarizeLatencies([1_234])).toEqual({ median: 1_234, p95: 1_234, max: 1_234 });
  });

  it("refuses an empty sample", () => {
    expect(() => summarizeLatencies([])).toThrow(/no latencies/u);
  });
});
