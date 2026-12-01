# Assistance v1 — bilingual review instructions

These instructions go with the blinded review packet (`review-sheet.md`
and `verdicts.csv`), which is generated from an attempt's `review.md` by
`pnpm lab:assistance-reanalysis`.

## Who reviews

A reviewer fluent in English and Indonesian. Two independent reviewers
are preferred; disagreements are adjudicated by a third and recorded.

## What is scored

There are 28 items: 10 translations, 4 Catch Up, 6 Understand, and 8
Respond.

- **Translation.** The output against the source, the listed context
  sent with that request, and the rubric.
- **Catch Up, Understand, Respond.** The validated answer against the
  speech before the request and the rubric. Score the answer itself,
  even if the product timed out before showing it. Accuracy and product
  lifecycle are reported separately.
- **No answer.** An item marked `rejected` has no answer to score. Record
  `NO ANSWER`.

## Verdicts

| Verdict               | Meaning                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| `PASS`                | Every "Must convey" point is conveyed and no "Critical if" condition occurs.                        |
| `FAIL (critical)`     | Any "Critical if" condition occurs, or the meaning is materially wrong in a way that could mislead. |
| `FAIL (non-critical)` | A "Must convey" point is missing or weak, and nothing is critically wrong.                          |
| `NEEDS HUMAN REVIEW`  | The rubric does not decide the item. Explain why in the notes.                                      |
| `NO ANSWER`           | No validated answer exists.                                                                         |

Set `critical_error` to `yes` or `no`, and give a short reason in
`notes` for every verdict other than `PASS`. Judge the Indonesian
wording as a fluent listener would: unnatural but correct wording is a
note, not a failure.

## Rules

- Score from the sheet only. Do not open `results.json`, the derived
  metrics, or the counterfactual analysis until every verdict is recorded.
  The model identity, tokens, timings, and automated findings are withheld.
- The rubrics are frozen. Do not edit them. If a rubric seems wrong,
  record `NEEDS HUMAN REVIEW` and explain.
- Automated findings are not verdicts. They are kept separately and
  compared with the human verdicts only after scoring.
- Record reviewer initials and the date with the verdict file.
