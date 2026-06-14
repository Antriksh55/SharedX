# DECISIONS.md

This is a log of every significant decision made while building the app: what was decided, the options considered, and why. Each entry is something you should be able to defend live, in your own words, including the option you didn't pick.

---

## D1. Tech Stack: Node.js + Express + raw SQL (mysql2) + MySQL + React (Vite) + JWT

**Options considered:**
- Spring Boot + MySQL + Thymeleaf
- FastAPI + SQLAlchemy + Postgres
- Django + Postgres (batteries-included)
- Express + Knex (query builder) + MySQL
- Express + raw SQL (mysql2) + MySQL

**Decision:** Express + raw SQL (mysql2) + MySQL + React.

**Why:** The live session requires explaining every line, including DB logic. Raw SQL means there's no ORM layer translating my intent into queries I'd have to reverse-engineer live — every query in `routes/*.js` is the literal SQL that runs. A query builder (Knex) or ORM (Prisma/JPA) would be faster to write but adds a translation layer I'd need to explain *and* defend ("why did the ORM generate this join?"). Given the 2-day timeline and the "no magic numbers" requirement from Rohan (which doubles as the evaluator's requirement), raw SQL was the safer trade: slightly more typing, zero hidden behavior.

**Trade-off accepted:** More boilerplate per route (manual parameter binding, manual joins). Mitigated by keeping query logic in small, single-purpose functions (`utils/balanceCalculator.js`, `utils/splitCalculator.js`) rather than inlining complex SQL everywhere.

---

## D2. Membership is time-bounded (`joined_at` / `left_at`), not a simple membership list

**Options considered:**
- A simple `group_members` table with no dates — membership is just "is this user in this group, yes/no, right now"
- Time-bounded membership with `joined_at`/`left_at`, queried as-of a given date

**Decision:** Time-bounded membership.

**Why:** This is the single decision that resolves both Sam's and Meera's complaints. Without dates, "is Sam in the group" is a single boolean that's either always true or always false — there's no way to say "Sam wasn't in the group in March." With `joined_at`/`left_at`, every expense split is validated against `wasActiveMember(groupId, userId, expense_date)` — membership as of the *expense's* date, not today's date. This is what makes "why would March electricity affect my balance" a query the database can answer correctly, not a manual fix.

**Trade-off accepted:** Slightly more complex membership queries (date range checks instead of a simple JOIN). Worth it — the alternative would require special-casing every CSV row involving Sam or Meera by hand.

---

## D3. Currency: store both original amount/currency AND a converted `amount_inr`, using a fixed exchange rate

**Options considered:**
- Convert USD to INR at import time and discard the original USD amount
- Store only USD/INR as separate columns per-currency (no unified balance column)
- Store both original (`amount`, `currency`) and converted (`amount_inr`), with a fixed documented exchange rate
- Fetch historical exchange rates per date from a live API

**Decision:** Store both original and converted amounts; use a fixed rate of ₹85/USD, documented in `exchange_rates` with an `effective_date` covering the whole CSV period.

**Why:** Priya's complaint is specifically that "a dollar is being treated as a rupee" — so the fix has to make currency conversion visible and correct, not just internally consistent. Storing the original amount preserves traceability (Rohan's "no magic numbers" — you can always see "this was $84, converted at 85 = ₹7140"). A live FX API would be more "realistic" but adds an external dependency, network calls during import, and non-reproducible results (the converted amount would change depending on when you ran the import) — none of which are worth it for a 2-day project with a fixed historical dataset. A fixed, documented rate is simple, reproducible, and easy to change live if asked ("what if the rate were 83 instead?" — change one row in `exchange_rates`, re-run balances).

**Trade-off accepted:** ₹85/USD is an approximation, not the exact historical rate for each transaction date. This is explicitly documented so it reads as a deliberate simplification, not an oversight.

---

## D4. Settlements are a separate table from expenses

**Options considered:**
- Keep settlements as expenses with a special `split_type` (e.g., `split_type = 'settlement'`)
- A separate `settlements` table: `paid_by`, `paid_to`, `amount`, no splits

**Decision:** Separate `settlements` table.

**Why:** Rows 14 and 38 in the CSV are both money transfers between two specific people, not costs shared by the group. If they lived in `expenses`, they'd need a split, and any split (even "100% to one person") is conceptually wrong — a settlement *changes* a balance, it doesn't *create* an expense to be divided. Keeping them separate makes the balance calculation simpler and more correct: `computeGroupBalances` treats expenses and settlements as two different kinds of ledger entries (credit the payer / debit the participants vs. credit the sender / debit the receiver), which maps directly to how a human would explain "Rohan paid Aisha back ₹5000" — it's not a shared cost, it's a transfer.

**Trade-off accepted:** The importer needs a detector for "this expense row is actually a settlement" (empty `split_type`/`split_details`, or a single-person `split_with` with explanatory notes). This detection logic is in `csvImporter.js`, applied to rows 14 and 38 in the CSV.

---

## D5. Negative amounts (row 26, -30 USD) are treated as refunds, not errors

**Options considered:**
- Reject negative amounts as invalid data
- Treat negative amount as an error, log it, skip the row
- Treat as a legitimate refund — import as a normal expense with a negative `amount_inr`, same split group as the original

**Decision:** Treat as a refund, import normally with negative `amount_inr`.

**Why:** The note explicitly says "one slot got cancelled" — this is domain context that makes the intent unambiguous. A -₹2550 expense (−30 × 85), split equally among the same group as the original parasailing expense, naturally reverses each person's share of that refund. The balance math (`SUM(amount_owed)` per person, where `amount_owed` can be negative) handles this with no special-casing — a negative split amount just nets out. Rejecting it or special-casing it would mean writing extra code to handle a case the existing math already handles correctly.

**Trade-off accepted:** This policy assumes negative amounts *with explanatory notes* are refunds. A negative amount with no note would be ambiguous — the policy is "refund if context supports it," not "negative = refund always," even though only one negative row exists in this dataset.

---

## D6. Duplicate "Thalassa dinner" (rows 24/25): first row wins, second is excluded pending approval

**Options considered:**
- Average the two amounts (₹2400 and ₹2450 → ₹2425)
- Keep both — let the group be double-charged, flag it
- Keep the higher amount (assume the lower one is missing something)
- Keep the first row by row order, exclude the second, flag for Meera's approval

**Decision:** First row wins; second row excluded, flagged for approval.

**Why:** Both rows describe what is almost certainly the same dinner (same date, same description root, same split group, different amounts logged by different payers — row 25's note literally says "Aisha also logged this I think hers is wrong"). There's no way to know *which* amount is correct without asking a human — guessing (averaging, picking the higher) would silently bake in a number nobody verified. "First row wins" is a deterministic rule (doesn't depend on amount, doesn't require judgment), and Meera's approval gate (her explicit request: "I want to approve anything the app deletes or changes") gives a path to override it if row 24 turns out to be the wrong one.

**Trade-off accepted:** "First by row order" is arbitrary in the sense that it has no relationship to which amount is *correct* — but it's transparent and consistent, which matters more than being "right" when rightness isn't determinable from the data.

---

## D7. Kabir (row 23) is excluded from the split, not added as a user

**Options considered:**
- Create a placeholder "external/guest" user for Kabir, include him in the split, and write off his share as a permanent group cost
- Exclude Kabir entirely; redistribute his share among the real group members (4-way split instead of 5-way)
- Reject the row entirely because it references an unknown person

**Decision:** Exclude Kabir; redistribute his share among Aisha, Rohan, Priya, and Dev.

**Why:** Kabir isn't a flatmate or a registered user — he's a one-day guest mentioned only in a `split_with` field for a single expense. Creating a user for him adds a permanent fixture to the `users` table for someone who will never log in, never appear in any other expense, and has no ongoing relationship with the group. The note "Kabir joined for the day" frames this as the flatmates fronting his share as a group cost, which is exactly what "exclude him, redistribute his share among the people who actually paid for it" represents. Rejecting the row outright would lose a legitimate group expense (parasailing) over one unexpected name in a list.

**Trade-off accepted:** This assumes the group is willing to absorb Kabir's cost. If their actual intent was "Dev owes us for Kabir," that's a different policy (treat Kabir's share as an unequal addition to Dev's share) — not chosen here because nothing in the data supports that specific interpretation over the simpler "group absorbed it" reading.

---

## D8. Percentage splits summing to 110% (rows 15, 32): normalize proportionally to 100%

**Options considered:**
- Reject the row as invalid (percentages must sum to 100)
- Treat the excess 10% as the payer's own extra contribution (payer absorbs it, others pay their stated %)
- Normalize every person's % proportionally so the total is exactly 100% (e.g., 30/110, 30/110, 30/110, 20/110)

**Decision:** Normalize proportionally.

**Why:** Both occurrences (rows 15 and 33) have the *identical* pattern — 30/30/30/20 — which strongly suggests a systematic data-entry habit rather than a one-off mistake with a specific intended correction. Proportional normalization preserves the *relative* weighting everyone agreed to (Meera was always meant to pay less than the other three, in a 20:30:30:30 ratio) while making the total mathematically valid. "Payer absorbs the extra 10%" would require knowing the payer's intent, which isn't stated. Rejecting both rows would mean two real group expenses don't get imported at all.

**Trade-off accepted:** Every participant's share shifts slightly from their stated percentage (e.g., Meera's 20% becomes 20/110 ≈ 18.18%, not exactly 20%). This is flagged in the Import Report so it's visible, not silent.

---

## D9. Rounding remainder in splits goes to the last participant

**Options considered:**
- Round each person's share independently (risk: sum of shares ≠ total expense, off by a few paise)
- Round each share down, give the remainder to the payer
- Round each share down, give the remainder to the last participant in the split list (deterministic order)

**Decision:** Remainder to the last participant in the split list.

**Why:** Splitting ₹100 three ways gives ₹33.33 each — summing to ₹99.99, not ₹100. Some rule has to absorb that ₹0.01. "Last participant" is deterministic and easy to state/reproduce: given the same split list in the same order, the same person always gets the remainder. This single rule is reused everywhere a split is computed — new expenses, CSV import, and the percentage-normalization in D8 — so there's exactly one rounding rule in the whole app.

**Trade-off accepted:** Whoever happens to be last in a `split_with` list absorbs rounding remainders slightly more often over time. At the amounts involved (≤ ₹0.01–0.02 per split), this is immaterial, but it's a real asymmetry worth being able to name.

---

## D10. Name normalization: case-insensitive + trim + prefix matching against existing users

**Options considered:**
- Exact string match only (reject anything that doesn't match a known user exactly)
- Case-insensitive + trim matching only
- Case-insensitive + trim + prefix matching (e.g., "Priya S" → "Priya")

**Decision:** Case-insensitive + trim + prefix matching.

**Why:** The CSV has `priya` (row 9, lowercase), `rohan ` (row 27, trailing space), and `Priya S` (row 11, a variant with a trailing initial). The first two are clearly the same person with a formatting slip — case-insensitive + trim handles those safely with zero ambiguity. `Priya S` is a step further: it's not an exact variant, but among the 5 known users (Aisha, Rohan, Priya, Meera, Sam), `Priya` is the only name that's a prefix of `Priya S`, so the match is unambiguous in this dataset. Exact-match-only would reject all three rows, losing real expenses.

**Trade-off accepted:** Prefix matching is a heuristic that *could* misfire with a larger user base (e.g., if both "Priya" and "Priyanka" existed, "Priya S" would be ambiguous). For this 5-user dataset it's safe, and every normalization is flagged in the Import Report.

---

## D11. Sam's `joined_at` = 2026-04-08 (his deposit date), not "mid-April"

**Options considered:**
- Set Sam's `joined_at` to a generic "mid-April" date (e.g., 2026-04-15), matching his quote loosely
- Set Sam's `joined_at` to 2026-04-08, the date of his deposit payment (row 38)

**Decision:** 2026-04-08.

**Why:** Row 38 (Sam's deposit) is already classified as a **settlement**, not an expense (D4) — settlements aren't gated by membership checks, only expense splits are. So technically, either join date works for row 38 itself. But 04-08 is the date Sam *actually* enters the household's financial picture in the data — using it avoids the odd situation of Sam having a financial record before his membership technically begins. Sam's complaint ("I moved in mid-April") is about *expenses*, specifically March electricity — and 04-08 still excludes him from every March expense, which is what actually matters. "Mid-April" in his quote is approximate language, not a hard constraint.

**Trade-off accepted:** None significant — both dates produce identical balance outcomes for Sam given what's in this CSV. 04-08 was chosen for being "true to the data."

---

## D12. Import is two-phase: `preview` (no DB writes) then `commit` (transactional write + anomaly log)

**Options considered:**
- Single-step import: parse and write directly to the database
- Two-step: `preview` (analyze, return anomaly list, no writes) → `commit` (re-run analysis, write everything transactionally)

**Decision:** Two-step preview/commit.

**Why:** Meera's requirement is "I want to approve anything the app deletes or changes" — that's impossible if the import writes to the database immediately. `preview` runs the exact same `analyzeImport()` pure function as `commit` but performs zero writes, so a user can review every anomaly and the resulting expense/settlement list *before* anything is committed. `commit` re-runs the same analysis (deterministic — same CSV in, same result out) and writes everything in a single transaction, plus populates `import_anomalies` for the Import Report.

**Trade-off accepted:** The CSV is analyzed twice (once for preview, once for commit) rather than caching the preview result. For a CSV this size (43 rows), re-analysis is effectively free; for a much larger file this would be worth caching (e.g., keyed by a hash of the file).

---

## D13. Import rejection voids records rather than deleting them

**Options considered:**
- Hard-delete all expenses/settlements created by a rejected import batch
- Soft-delete: mark created expenses `is_voided = TRUE` (excluded from balances, retained in DB); delete settlements created by the batch

**Decision:** Soft-delete via `is_voided` for expenses; hard-delete for settlements created by the batch.

**Why:** Financial data that's already been committed shouldn't disappear silently — even on rejection, there should be a trail. `is_voided = TRUE` keeps the row in `expenses` (visible in a direct audit) but excludes it from `computeGroupBalances`. Settlements are deleted rather than voided because settlements don't have an `is_voided` column — a settlement is binary (it either counts or it doesn't).

**Trade-off accepted:** Approving a *previously-rejected* batch does not auto-restore voided records — re-import is required. Also: hard-deleting settlements on rejection is an inconsistency with how expenses are handled. Flagged here as a known asymmetry, acceptable for this dataset's scale but worth normalizing (adding `is_voided` to `settlements` too) in a future iteration.

---

## D14. Row 34's ambiguous date (`04/05/2026`) interpreted as DD/MM (5 April 2026)

**Options considered:**
- Interpret as MM/DD (4 May 2026)
- Interpret as DD/MM (5 April 2026)
- Reject the row as unparseable

**Decision:** DD-MM → 5 April 2026.

**Why:** Every other date in the file uses `DD-MM-YYYY` (e.g., `01-02-2026`, `08-03-2026`). The note on row 34 itself says "is this April 5 or May 4? format is a mess" — the person who entered it was unsure, which means we can't defer to their intent. Consistency with the dominant format (`DD-MM`) is the most defensible default. Practically, the `split_with` for row 34 is Aisha/Rohan/Priya (no Sam, no Meera), which is consistent with the group's April composition regardless of which interpretation is chosen — so the date choice affects the displayed date, not who's in the split.

**Trade-off accepted:** If the true intended date was 4 May 2026 (MM-DD), this is wrong — but it's flagged in the Import Report as an assumption, not presented as fact, and it's correctable by editing the expense after import.

---

## D15. CSV import is exact-as-provided — no hand-editing before import

**Decision:** The importer reads `expenses_export.csv` byte-for-byte as given; all 22 issues are handled in code (`csvImporter.js`), never by pre-cleaning the file.

**Why:** This was an explicit assignment constraint, but it's also the only approach that produces a real, reusable Import Report — if the file were hand-edited first, the "anomalies detected" list would be fiction (things that were already fixed before the importer ever saw them). Every transformation (date parsing, amount cleaning, name normalization, currency conversion, duplicate handling) happens in `utils/*.js` and is visible in the Import Report's `action_taken` column.
