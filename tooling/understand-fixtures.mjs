const rollout = "Today's rollout is still tentative. The review must check retry behavior.";
const approver = "Mira is the release approver.";
const clarification = "By it I mean the feature flag.";
const rollback = "The rollback could target the feature flag or the migration.";

export const understandTurns = [
  {
    source: rollout,
    translation:
      "Peluncuran hari ini masih tentatif. Peninjauan harus memeriksa perilaku percobaan ulang.",
  },
  {
    source: "Please vet the change before rollout.",
    translation: "Tolong tinjau kelayakan perubahan sebelum peluncuran.",
    quote: "vet",
    claims: [
      [
        "stated",
        "Periksa kelayakan perubahan sebelum peluncuran, termasuk perilaku percobaan ulang.",
        rollout,
      ],
    ],
  },
  { source: approver, translation: "Mira berwenang menyetujui peluncuran." },
  {
    source: "Mira must sign off on the rollout.",
    translation: "Mira harus menyetujui peluncuran.",
    quote: "sign off",
    claims: [
      ["stated", "Mira harus memberikan persetujuan untuk peluncuran.", approver],
      ["unknown", "Persetujuannya belum dikonfirmasi."],
    ],
  },
  {
    source: "Could we hold off until staging passes?",
    translation: "Bisakah kita menunggu sampai uji staging lulus?",
    quote: "hold off",
    claims: [
      [
        "stated",
        "Pembicara bertanya apakah peluncuran bisa ditunda sampai uji staging lulus.",
        rollout,
      ],
      ["inferred", "Ini mungkin permintaan untuk menunda."],
      ["unknown", "Belum ada keputusan atau persetujuan yang dinyatakan."],
    ],
  },
  { source: rollback, translation: "Rollback dapat diterapkan pada feature flag atau migrasi." },
  {
    source: "Roll it back after Mira approves.",
    translation: "Lakukan rollback setelah Mira menyetujuinya.",
    quote: "it",
    claims: [
      [
        "unknown",
        "Belum jelas apakah yang harus di-rollback adalah feature flag atau migrasi. Persetujuan Mira tetap menjadi syarat.",
        rollback,
      ],
    ],
  },
  {
    source: "Do not restart unless the backup has finished.",
    translation: "Jangan mulai ulang sebelum pencadangan selesai.",
    quote: "unless",
    claims: [
      [
        "stated",
        "Jangan mulai ulang sebelum pencadangan selesai. Selesainya pencadangan bukan perintah untuk mulai ulang.",
      ],
    ],
  },
  {
    source: "The vet will inspect the animal.",
    translation: "Dokter hewan akan memeriksa hewan itu.",
    quote: "vet",
    claims: [["stated", "Vet berarti dokter hewan dalam kalimat ini."]],
  },
  {
    source: "I’ll sign off now and leave the call.",
    translation: "Saya pamit dan akan keluar dari panggilan ini.",
    quote: "sign off",
    claims: [["stated", "Pembicara akan pamit dan keluar dari panggilan."]],
  },
  {
    source: "Roll it back after Mira approves.",
    translation: "Lakukan rollback setelah Mira menyetujuinya.",
    quote: "it",
    requires: clarification,
    claims: [
      [
        "stated",
        "Yang harus di-rollback adalah feature flag, setelah Mira menyetujuinya.",
        clarification,
      ],
    ],
  },
  { source: clarification, translation: "Yang saya maksud adalah feature flag." },
  {
    source: "I’ll send the rollout plan by noon if the staging test passes.",
    translation:
      "Saya akan mengirim rencana peluncuran paling lambat pukul 12.00 jika uji staging lulus.",
    quote: "by noon",
    claims: [
      [
        "stated",
        "Saya akan mengirim rencana peluncuran paling lambat pukul 12.00 jika uji staging lulus.",
      ],
    ],
  },
];

export function explainFixture({
  sessionId,
  generation,
  targetLanguage,
  selected,
  cutoff,
  evidence,
}) {
  if (targetLanguage !== "id") return undefined;
  const original = evidence.find(
    (row) => row.id === selected.id && row.revision === selected.revision,
  );
  const variants = understandTurns.filter((item) => item.source === original?.text);
  const turn =
    variants.find(
      (item) =>
        item.requires &&
        evidence.some((row) => row.text === item.requires && row.sequence > selected.sequence),
    ) ?? variants.find((item) => !item.requires);
  if (!turn?.claims || !original) return undefined;
  const claims = turn.claims.flatMap(([kind, text, support]) => {
    const context = evidence.find((row) => row.text === support);
    if (support && !context) return [];
    return [
      {
        kind,
        text,
        citations: [original, ...(context ? [context] : [])].map(({ id, revision }) => ({
          id,
          revision,
        })),
      },
    ];
  });
  return { sessionId, generation, targetLanguage, selected, cutoff, quote: turn.quote, claims };
}
