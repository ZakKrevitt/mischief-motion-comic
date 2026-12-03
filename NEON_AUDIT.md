# Neon audit fixes, 2 December 2026

These fixes preserve the committed demo media and existing saved outputs. No paid provider calls were made during verification.

| Finding | Frequency (1–10) | Impact (1–10) | Score | Finding addressed |
| --- | --- | --- | --- | --- |
| 80 | 3 | 8 | 24 | selectPanels does not deduplicate panel IDs, so duplicate entries in --panels (e.g. 1,1 or 1,p1) cause concurrent double-submission of paid jobs. |

Verification: 58 offline tests passed; TypeScript typecheck passed. Tests use local fixtures or mocked provider responses. Existing demo artifacts are unchanged.
