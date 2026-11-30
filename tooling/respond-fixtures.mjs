export const respondTurns = [
  {
    source: "The pilot starts Monday only if staging passes.",
    translation: "Pilot dimulai hari Senin hanya jika uji staging lulus.",
  },
  {
    source: "Can the pilot start on Monday?",
    translation: "Apakah pilot bisa dimulai hari Senin?",
    outcome: "grounded",
    reply: "Only if staging passes.",
    explanation: "Pilot bisa dimulai hari Senin, tetapi hanya jika uji staging lulus.",
    support: "The pilot starts Monday only if staging passes.",
  },
  {
    source:
      "Correction: the pilot cannot start Monday. Tuesday is possible only if staging passes by noon.",
    translation:
      "Koreksi: pilot tidak bisa dimulai hari Senin. Selasa memungkinkan hanya jika uji staging lulus paling lambat pukul 12.00.",
  },
  {
    source: "Could the pilot still start on Monday?",
    translation: "Apakah pilot masih bisa dimulai hari Senin?",
    outcome: "grounded",
    reply: "No. Tuesday is possible only if staging passes by noon.",
    explanation:
      "Senin tidak memungkinkan. Selasa hanya memungkinkan jika uji staging lulus paling lambat pukul 12.00.",
    support:
      "Correction: the pilot cannot start Monday. Tuesday is possible only if staging passes by noon.",
  },
  {
    source: "Could that go out today?",
    translation: "Apakah itu bisa dikirim hari ini?",
    outcome: "clarification",
    reply: "Are you asking about the pilot or the full rollout?",
    explanation: "Tanyakan apakah yang dimaksud pilot atau peluncuran penuh.",
  },
  {
    source: "Are you available tomorrow?",
    translation: "Apakah Anda tersedia besok?",
    outcome: "needs-user-input",
    explanation: "Konfirmasi dulu apakah Anda tersedia besok.",
  },
];

export function respondFixture({ sessionId, generation, selected, cutoff, evidence }) {
  const source = evidence.find(
    (row) => row.id === selected.id && row.revision === selected.revision,
  );
  const turn = respondTurns.find((turn) => turn.source === source?.text && turn.outcome);
  if (!turn) return undefined;
  const support = evidence.find((row) => row.text === turn.support);
  if (turn.support && !support) return undefined;
  if (turn === respondTurns[1] && cutoff !== source.sequence) return undefined;
  return {
    sessionId,
    generation,
    selected,
    cutoff,
    outcome: turn.outcome,
    explanation: turn.explanation,
    ...(turn.reply === undefined ? {} : { reply: turn.reply }),
    citations: [source, ...(support ? [support] : [])].map(({ id, revision }) => ({
      id,
      revision,
    })),
  };
}
