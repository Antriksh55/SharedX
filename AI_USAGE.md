# AI_USAGE.md

## AI Tool Used

**Claude (Anthropic)** — used as a conversational development collaborator throughout the project: requirements analysis, CSV anomaly cataloging, schema design, backend implementation (Express routes, SQL, import pipeline), and documentation (this file, SCOPE.md, DECISIONS.md, README.md).

---

## Key Prompts

These are the prompts that shaped the major decisions and structure of the project (paraphrased from the actual conversation):

1. **Initial scoping:** *"Help me build this [assignment]"* — followed by a back-and-forth to settle on a tech stack (Node/Express + React + MySQL, raw SQL via mysql2, JWT auth, Tailwind).

2. **Anomaly discovery:** *"[Uploaded expenses_export.csv] — ask me before doing anything"* — prompted Claude to inspect the CSV and produce a full catalog of anomalies before any code was written. This produced the initial list of 22 issues across 12+ deliberate problems.

3. **Schema-first ordering:** When asked whether to do schema or anomaly-policy first, Claude proposed schema first, reasoning that "the anomaly policies depend on what the schema can represent." This ordering was accepted.

4. **Policy proposals:** *"Propose answers"* — for each of the 7 open policy questions (negative amounts, duplicate dinners, Kabir, percentage normalization, settlements, USD conversion, ambiguous date), Claude proposed a default policy with reasoning, framed as DECISIONS.md entries, for review/pushback.

5. **Incremental build with checkpoints:** Throughout the backend build, Claude proposed a phased build order (schema → auth → groups/membership → expenses/splits → balances/settlements → CSV import → frontend → docs/deploy) and paused at each phase boundary to ask whether to continue — used to keep the build reviewable rather than one large unexplained dump.

6. **Sam's join date:** *"How should Sam's join date interact with his deposit expense (row 38, dated April 8)? — Do it in best way"* — Claude reasoned through the settlement-vs-expense distinction and proposed `joined_at = 2026-04-08`, which was accepted (see DECISIONS.md, D11).

7. **Documentation pass (this set of files):** *"write [README, SCOPE, DECISIONS, AI_USAGE] in detail like how it is made"* — Claude was asked to write up the deliverables based on the actual decisions and code produced during the build, not generic templates.

---

## Cases Where the AI Produced Something Wrong

### 1. Initial schema didn't account for percentage-normalization affecting `share_value` vs. `amount_owed`

**What happened:** In the first pass of `expense_splits`, the schema stored `share_value` (the raw % or share-unit from the CSV) and `amount_owed` (the computed INR amount). When designing the percentage-normalization policy for rows 15/32 (110% → 100%), the initial implementation risk was storing the *normalized* percentage in `share_value` — which would silently overwrite what the CSV actually said (30/30/30/20), losing the information that the raw data summed to 110%.

**How it was caught:** While reviewing the anomaly-policy proposals, it became clear that `share_value` needs to represent "what was actually in the source data" for traceability (Rohan's "no magic numbers" requirement applies here too — if someone asks "why does Meera owe 18.18% instead of 20%?", the answer needs to reference the *original* 20% and the normalization rule, not just show 18.18% with no history).

**What was changed:** `share_value` stores the **raw** value (e.g., Meera's stated 20%), and `amount_owed` stores the **final, normalized** INR amount. The normalization itself (110% → 100%) is documented as a rule in DECISIONS.md (D8) and flagged per-row in the Import Report — so the gap between "what was entered" and "what was charged" is visible in two places (the anomaly log and the raw vs. final split values) rather than collapsed into one number.

---

### 2. First draft of duplicate-detection logic risked silently dropping a legitimate expense

**What happened:** Early framing of the "possible duplicate" check (rows 24/25, "Thalassa dinner" with two different amounts from two different payers) considered matching purely on `(date, description-similarity)`. Under a looser similarity threshold, this could also flag two *genuinely different* same-day dinners with similar descriptions (e.g., two different "dinner" entries on the same date) as duplicates — and the proposed default action for a detected duplicate was "exclude the second row."

**How it was caught:** Working through the actual policy question — "if two people logged the same dinner with different amounts, which row wins?" — surfaced that the detection needs to be conservative: matching on date *and* description similarity *and* same split-group/participants, not just date+description. A looser match risks silently excluding a real, distinct expense that happens to share a date and a generic word like "dinner."

**What was changed:** The duplicate check requires agreement across date, description similarity, **and** the participant set (`split_with`), and even then the action is "flag and exclude the second, pending Meera's approval" — not a silent permanent deletion. This is the direct implementation of Meera's "I want to approve anything the app deletes or changes" requirement, which exists specifically because automatic duplicate-resolution is exactly the kind of thing that can silently discard real data if the match criteria are too loose.

---

### 3. Settlement-rejection rollback initially proposed as fully automatic, including settlements

**What happened:** When implementing "what happens if an import batch is rejected," the first instinct was to make rejection fully symmetric and automatic for both expenses and settlements — i.e., rejecting a batch would mark all its expenses `is_voided = TRUE` **and** automatically delete all its settlements, with no distinction and no note about edge cases (e.g., what if a settlement created by that import has *already* been referenced by a later balance calculation someone has acted on?).

**How it was caught:** While documenting D13, it became clear that "automatically and silently roll back already-committed financial data" is a stronger claim than the assignment actually requires, and is genuinely risky — once `is_voided` is checked by `computeGroupBalances`, voiding an expense retroactively changes everyone's displayed balance with no audit trail explaining *why* a balance changed between two views of the app.

**What was changed:** Rejection was scoped down to: (1) voiding expenses (reversible, auditable — the row still exists, just excluded from sums) and (2) deleting settlements created by the batch (since settlements have no `is_voided` column and a settlement either counts or it doesn't). This was then **explicitly documented as an inconsistency** in DECISIONS.md (D13) rather than presented as a finished, symmetric design — i.e., the AI's first version overstated how "done" the rollback behavior was, and the fix was as much about documentation honesty as code: flagging "this is asymmetric and here's why that's an acceptable-for-now trade-off" instead of letting it look like a deliberate, complete design.

---

## General Notes on AI Collaboration

- Claude was used interactively, with explicit checkpoints ("continue?", "ask me before doing anything") rather than being given the whole assignment and asked to produce a finished app — this kept every architectural decision (schema, anomaly policies, build order) visible and reviewable before code was written.

- The anomaly catalog (22 issues) was produced by Claude reading the CSV directly, but every **policy** for handling each anomaly was reviewed, and in several cases (above) revised after working through the specific wording of each flatmate's complaint — the complaints in the assignment (Aisha, Rohan, Priya, Sam, Meera) were treated as acceptance criteria, not flavor text.

- All code produced was read and is explainable line-by-line, per the assignment's live-session requirement — this AI_USAGE.md exists specifically to document where that reading process changed something, not just where it confirmed something.
