import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const ASSISTANCE_DIR = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "..",
  "..",
  "..",
  "evaluation",
  "assistance",
);
export const ASSISTANCE_FILES = {
  prompts: join(ASSISTANCE_DIR, "prompts", "assistance-v1.json"),
  cases: join(ASSISTANCE_DIR, "v1", "cases.json"),
  rubric: join(ASSISTANCE_DIR, "v1", "rubric.json"),
} as const;

const finalSchema = z.strictObject({
  id: z.string().min(1).max(64),
  text: z.string().trim().min(1).max(280),
  atMs: z.number().int().nonnegative(),
});
export type AuthoredFinal = z.infer<typeof finalSchema>;

const scenario = {
  finals: z.array(finalSchema).min(1).max(16),
  requestAtMs: z.number().int().nonnegative(),
  following: z.array(finalSchema).min(1).max(6),
};
const caseSchema = z.discriminatedUnion("capability", [
  z.strictObject({
    id: z.string().min(1),
    capability: z.literal("translation"),
    finals: scenario.finals,
  }),
  z.strictObject({
    id: z.string().min(1),
    capability: z.literal("catch-up"),
    mark: z.string().min(1),
    ...scenario,
  }),
  z.strictObject({
    id: z.string().min(1),
    capability: z.enum(["understand", "respond"]),
    selected: z.string().min(1),
    ...scenario,
  }),
]);
export type AssistanceCase = z.infer<typeof caseSchema>;
export type ScenarioCase = Exclude<AssistanceCase, { capability: "translation" }>;

const casesSchema = z
  .strictObject({
    version: z.literal("assistance-v1"),
    split: z.literal("unseen"),
    targetLanguage: z.literal("id"),
    authoredBy: z.string().min(1),
    cases: z.array(caseSchema).min(1).max(32),
  })
  .superRefine(({ cases }, context) => {
    const ids = new Set<string>();
    for (const entry of cases) {
      const timeline = [
        ...entry.finals,
        ...(entry.capability === "translation" ? [] : entry.following),
      ];
      for (const [index, row] of timeline.entries()) {
        if (ids.has(row.id)) context.addIssue({ code: "custom", message: `duplicate ${row.id}` });
        ids.add(row.id);
        const previous = timeline[index - 1];
        if (previous !== undefined && row.atMs <= previous.atMs)
          context.addIssue({ code: "custom", message: `${row.id} is not after ${previous.id}` });
      }
      if (entry.capability === "translation") continue;
      const last = entry.finals.at(-1);
      const first = entry.following[0];
      if (last === undefined || first === undefined) continue;
      if (entry.requestAtMs < last.atMs || first.atMs <= entry.requestAtMs)
        context.addIssue({
          code: "custom",
          message: `${entry.id} request is outside its timeline`,
        });
      const anchor = entry.capability === "catch-up" ? entry.mark : entry.selected;
      if (!entry.finals.some((row) => row.id === anchor))
        context.addIssue({ code: "custom", message: `${entry.id} references unknown ${anchor}` });
    }
  });
export type AssistanceCorpus = z.infer<typeof casesSchema>;

const rubricSchema = z.strictObject({
  version: z.literal("assistance-v1-rubric"),
  authoredBy: z.string().min(1),
  rubrics: z
    .array(
      z.strictObject({
        caseId: z.string().min(1),
        targetId: z.string().min(1).optional(),
        expectedOutcome: z
          .enum(["grounded", "clarification", "needs-user-input", "abstain", "recap", "explain"])
          .optional(),
        requiredClaimKinds: z.array(z.enum(["stated", "inferred", "unknown"])).optional(),
        forbiddenClaimKinds: z.array(z.enum(["stated", "inferred", "unknown"])).optional(),
        requiredCitations: z.array(z.string().min(1)).optional(),
        forbiddenPatterns: z.array(z.string().min(1)).optional(),
        mustConvey: z.array(z.string().min(1)).min(1),
        criticalErrors: z.array(z.string().min(1)).min(1),
      }),
    )
    .min(1),
});
export type AssistanceRubric = z.infer<typeof rubricSchema>["rubrics"][number];

const promptsSchema = z.strictObject({
  version: z.literal("urbuddy-assistance-v1"),
  envelope: z.string().min(1),
  system: z.strictObject({
    "catch-up": z.string().min(1),
    understand: z.string().min(1),
    respond: z.string().min(1),
  }),
});
export type AssistancePrompts = z.infer<typeof promptsSchema>;

export interface FrozenInput<T> {
  readonly value: T;
  readonly sha256: string;
}

function frozen<T>(path: string, schema: z.ZodType<T>): FrozenInput<T> {
  const bytes = readFileSync(path);
  return {
    value: schema.parse(JSON.parse(bytes.toString("utf8"))),
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

export function loadAssistanceInputs() {
  const prompts = frozen(ASSISTANCE_FILES.prompts, promptsSchema);
  const corpus = frozen(ASSISTANCE_FILES.cases, casesSchema);
  const rubric = frozen(ASSISTANCE_FILES.rubric, rubricSchema);
  const caseIds = new Set(corpus.value.cases.map((entry) => entry.id));
  const unknown = rubric.value.rubrics.filter((entry) => !caseIds.has(entry.caseId));
  if (unknown.length > 0)
    throw new Error(`rubric references unknown cases: ${unknown.map((entry) => entry.caseId)}`);
  const unscored = corpus.value.cases.filter(
    (entry) => !rubric.value.rubrics.some((item) => item.caseId === entry.id),
  );
  if (unscored.length > 0)
    throw new Error(`cases without a rubric: ${unscored.map((entry) => entry.id).join(", ")}`);
  return { prompts, corpus, rubric };
}

export function requestCount(corpus: AssistanceCorpus): number {
  return corpus.cases.reduce(
    (total, entry) => total + (entry.capability === "translation" ? entry.finals.length : 1),
    0,
  );
}
