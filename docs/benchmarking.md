# Benchmarking

## Goal

Validate token efficiency claims.

---

## Test Projects

- DevMap
- DevNote
- Public project

---

## Questions

- How does authentication work?
- Explain user flow.
- Where is database access implemented?
- Which files are most important?
- Who can call a given endpoint, and what does it write?
- Which requests modify a given model?

---

## Scenario A

Raw files.

---

## Scenario B

`.devmap/index.json` and feature maps.

---

## Scenario C

Operation cards through `devmap trace` and `devmap data`.

---

## Metrics

Record:

- prompt_tokens
- completion_tokens
- total_tokens
- files opened
- whether the answer matches the source

---

## Rule

No efficiency claims before benchmark results exist.