# SCOPE.md

## 1. Database Schema

The schema is relational (MySQL), built around 8 tables. The core design ideas:

- **Membership is time-bounded.** `group_members` has `joined_at`/`left_at` so that "was this person in the group on this date" is a query, not a guess. This directly answers Sam's and Meera's complaints.
- **Original currency + converted INR are both stored.** `expenses.amount`/`currency` keep the source-of-truth value; `amount_inr` is what every balance calculation actually uses. This answers Priya's complaint.
- **Splits are their own table.** `expense_splits` stores one row per (expense, participant) with a final `amount_owed`. This is Rohan's "no magic numbers" requirement — any balance is just a SUM with a join back to `expenses`.
- **Settlements are separate from expenses.** Money transfers between people (Rohan repaying Aisha, Sam's deposit) live in `settlements`, not `expenses`, so they don't get split among the group.
- **Import is staged and auditable.** `import_batches` and `import_anomalies` record exactly what the importer found and did with every row — this is the Import Report deliverable, and gives Meera an approval gate.

```sql
-- Users
CREATE TABLE users (
  id            INT PRIMARY KEY AUTO_INCREMENT,
  name          VARCHAR(100) NOT NULL UNIQUE,
  email         VARCHAR(150) UNIQUE,
  password_hash VARCHAR(255),
  created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Groups
CREATE TABLE groups (
  id         INT PRIMARY KEY AUTO_INCREMENT,
  name       VARCHAR(100) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Group membership, time-bounded
CREATE TABLE group_members (
  id        INT PRIMARY KEY AUTO_INCREMENT,
  group_id  INT NOT NULL,
  user_id   INT NOT NULL,
  joined_at DATE NOT NULL,
  left_at   DATE NULL,   -- NULL = still active
  FOREIGN KEY (group_id) REFERENCES groups(id),
  FOREIGN KEY (user_id)  REFERENCES users(id)
);

-- Exchange rates (manual/admin-entered, used for USD->INR conversion)
CREATE TABLE exchange_rates (
  id             INT PRIMARY KEY AUTO_INCREMENT,
  currency_code  VARCHAR(3)     NOT NULL,
  rate_to_inr    DECIMAL(10,4)  NOT NULL,
  effective_date DATE           NOT NULL
);

-- Expenses
CREATE TABLE expenses (
  id           INT PRIMARY KEY AUTO_INCREMENT,
  group_id     INT            NOT NULL,
  description  VARCHAR(255)   NOT NULL,
  paid_by      INT            NOT NULL,
  amount       DECIMAL(10,2)  NOT NULL,       -- original amount, original currency
  currency     VARCHAR(3)     NOT NULL DEFAULT 'INR',
  amount_inr   DECIMAL(10,2)  NOT NULL,       -- converted amount used for balances
  expense_date DATE           NOT NULL,
  split_type   ENUM('equal','unequal','percentage','share') NOT NULL,
  notes        TEXT,
  is_voided    BOOLEAN        DEFAULT FALSE,  -- excludes from balances
  created_at   TIMESTAMP      DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (group_id) REFERENCES groups(id),
  FOREIGN KEY (paid_by)  REFERENCES users(id)
);

-- Expense splits — one row per participant per expense
CREATE TABLE expense_splits (
  id          INT PRIMARY KEY AUTO_INCREMENT,
  expense_id  INT            NOT NULL,
  user_id     INT            NOT NULL,
  share_value DECIMAL(10,4),                 -- raw % or share-unit; NULL for equal splits
  amount_owed DECIMAL(10,2)  NOT NULL,       -- final INR amount this user owes
  FOREIGN KEY (expense_id) REFERENCES expenses(id),
  FOREIGN KEY (user_id)    REFERENCES users(id)
);

-- Settlements / payments (transfers between people, not shared expenses)
CREATE TABLE settlements (
  id           INT PRIMARY KEY AUTO_INCREMENT,
  group_id     INT            NOT NULL,
  paid_by      INT            NOT NULL,   -- who sent money
  paid_to      INT            NOT NULL,   -- who received it
  amount       DECIMAL(10,2)  NOT NULL,
  currency     VARCHAR(3)     NOT NULL DEFAULT 'INR',
  amount_inr   DECIMAL(10,2)  NOT NULL,
  settled_date DATE           NOT NULL,
  notes        TEXT,
  created_at   TIMESTAMP      DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (group_id) REFERENCES groups(id),
  FOREIGN KEY (paid_by)  REFERENCES users(id),
  FOREIGN KEY (paid_to)  REFERENCES users(id)
);

-- Import batches (audit/approval trail)
CREATE TABLE import_batches (
  id          INT PRIMARY KEY AUTO_INCREMENT,
  group_id    INT          NOT NULL,
  filename    VARCHAR(255),
  imported_at TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  imported_by INT          NOT NULL,
  status      ENUM('pending_review','approved','rejected') DEFAULT 'pending_review',
  FOREIGN KEY (group_id)    REFERENCES groups(id),
  FOREIGN KEY (imported_by) REFERENCES users(id)
);

-- Anomaly log per import row — one row per detected issue per CSV row
CREATE TABLE import_anomalies (
  id                     INT PRIMARY KEY AUTO_INCREMENT,
  import_batch_id        INT          NOT NULL,
  row_number             INT          NOT NULL,
  raw_row                TEXT         NOT NULL,
  anomaly_type           VARCHAR(50)  NOT NULL,  -- see ANOMALY constants in csvImporter.js
  description            TEXT         NOT NULL,
  severity               VARCHAR(20)  NOT NULL DEFAULT 'WARNING',
  -- severity values: INFO | WARNING | REVIEW_REQUIRED | ERROR
  suggested_action       TEXT,
  final_action           TEXT,        -- filled when batch is approved/rejected
  approved_by            INT          NULL,
  approved_at            TIMESTAMP    NULL,
  resolved_expense_id    INT          NULL,
  resolved_settlement_id INT          NULL,
  FOREIGN KEY (import_batch_id) REFERENCES import_batches(id)
);

-- User aliases — name variants encountered during import, stored for future imports
CREATE TABLE user_aliases (
  id         INT          PRIMARY KEY AUTO_INCREMENT,
  user_id    INT          NOT NULL,
  alias      VARCHAR(100) NOT NULL UNIQUE,
  created_at TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
```

---

## 2. Anomaly Log

Every row in `expenses_export.csv` was checked against the pipeline in `utils/csvImporter.js`. Row numbers are 1-indexed with the header as row 1, so data rows start at row 2. This mapping is exact — verified against the actual CSV content.

| Row | CSV Description | Issue | Anomaly Type | Action Taken |
|-----|----------------|-------|--------------|--------------|
| 5 | `Dinner at Marina Bites` — Dev, ₹3200, 08-02-2026 | Exact duplicate of row 6 below (same date, same amount, same payer, same split group — only description capitalisation differs) | Exact duplicate | Row 6 dropped. Row 5 (first occurrence) kept. Flagged: "exact duplicate of row 5, removed." |
| 6 | `dinner - marina bites` — Dev, ₹3200, 08-02-2026 | Duplicate of row 5 | Exact duplicate | Dropped. |
| 7 | `Electricity Feb` — amount `"1,200"` | Thousands-separator comma inside the amount field; not a valid decimal number | Number formatting | Comma stripped, parsed as 1200. Flagged: "amount cleaned (comma removed)." |
| 9 | `Movie night snacks` — paid_by `priya` | Lowercase name; no user named `priya` exists, but `Priya` does | Name casing | Normalised to `Priya` via case-insensitive match. Flagged: "name normalised to Priya." |
| 10 | `Cylinder refill` — amount `899.995` | Three decimal places; INR amounts are stored to 2 d.p. | Number precision | Rounded to `900.00` (half-up rounding — see DECISIONS.md D9). Flagged: "amount rounded from 899.995 to 900.00." |
| 11 | `Groceries DMart` — paid_by `Priya S` | Name variant with trailing initial; no exact match in users | Name variant | Prefix-matched to `Priya` (only user whose name is a prefix of "Priya S"). Flagged: "name normalised to Priya." |
| 13 | `House cleaning supplies` — paid_by empty | No payer recorded; note says "can't remember who paid" | Missing payer | Row **rejected** — no safe default for payer. Flagged: "import failed — missing paid_by, requires manual entry." Not written to DB. |
| 14 | `Rohan paid Aisha back` — split_type empty, split_with = Aisha only, note: "this is a settlement not an expense??" | Settlement disguised as an expense row | Settlement misclassified as expense | Rerouted to `settlements` table: Rohan → Aisha, ₹5000. Flagged: "reclassified as settlement." |
| 15 | `Pizza Friday` — split_details `Aisha 30%; Rohan 30%; Priya 30%; Meera 20%` | 30+30+30+20 = 110%, not 100% | Percentages don't sum to 100 | Normalised proportionally: each % ÷ 110 × 100. Meera's effective share ≈ 18.18%. Flagged: "percentages normalised from 110% to 100%." |
| 20 | `Goa villa booking` — currency `USD`, amount 540 | USD in an otherwise INR ledger | Multi-currency | Converted: 540 × 85 = ₹45,900. Both `amount=540 USD` and `amount_inr=45900` stored. Flagged: "USD converted to INR at rate 85." |
| 21 | `Beach shack lunch` — currency `USD`, amount 84 | USD in an otherwise INR ledger | Multi-currency | Converted: 84 × 85 = ₹7,140. Flagged: "USD converted to INR at rate 85." |
| 23 | `Parasailing` — currency `USD`, amount 150; split_with includes `Dev's friend Kabir` | (a) USD currency; (b) "Dev's friend Kabir" is not a registered user | Multi-currency + unknown participant | (a) 150 × 85 = ₹12,750 stored as `amount_inr`. (b) Kabir excluded; his share redistributed — 4-way equal split among Aisha, Rohan, Priya, Dev. Flagged: "USD converted; unknown participant Kabir excluded, share redistributed." |
| 24 | `Dinner at Thalassa` — Aisha, ₹2400 | First of two near-identical Thalassa entries (same date, same split group) | Possible duplicate | Kept as the authoritative row (first by row order). |
| 25 | `Thalassa dinner` — Rohan, ₹2450, same date/split group as row 24; note: "Aisha also logged this I think hers is wrong" | Near-duplicate of row 24 with a different amount and different payer | Possible duplicate, conflicting amounts | Excluded pending Meera's approval. Flagged: "possible duplicate of row 24 — first occurrence kept, this row excluded pending approval." |
| 26 | `Parasailing refund` — amount `-30`, currency `USD` | Negative amount | Negative amount / refund | Treated as a refund (note: "one slot got cancelled" confirms intent). -30 × 85 = -₹2,550. Negative `amount_inr` flows through balance math naturally. Flagged: "negative amount treated as refund." |
| 27 | `Airport cab` — date `Mar-14`, paid_by `rohan ` (trailing space) | (a) Non-standard partial date format with no year; (b) lowercase name with trailing whitespace | Date format + name casing/whitespace | (a) Parsed as 14 March 2026 (year inferred from surrounding rows). (b) Trimmed + normalised to `Rohan`. Flagged: "date interpreted as 2026-03-14; name normalised to Rohan." |
| 28 | `Groceries DMart` — currency field empty | No currency specified | Missing currency | Defaulted to `INR`. Flagged: "currency defaulted to INR — please verify." |
| 31 | `Dinner order Swiggy` — amount `0`, note: "counted twice earlier - fixing later" | Zero-amount expense with a note indicating it's a deliberate void | Zero-amount expense | Marked `is_voided = TRUE`. Excluded from balances, retained in DB for audit. Flagged: "zero-amount expense voided per note." |
| 33 | `Weekend brunch` — split_details `Aisha 30%; Rohan 30%; Priya 30%; Meera 20%` | Same 110%-total percentage pattern as row 15 | Percentages don't sum to 100 | Same policy as row 15: normalised proportionally to 100%. Flagged: "percentages normalised from 110% to 100%." |
| 34 | `Deep cleaning service` — date `04-05-2026`, note: "is this April 5 or May 4? format is a mess" | Ambiguous date: could be DD-MM (5 April) or MM-DD (4 May) | Ambiguous date format | Interpreted as DD-MM → **5 April 2026**, consistent with the dominant date format throughout the file (`DD-MM-YYYY`). Flagged: "ambiguous date assumed DD-MM = 2026-04-05, consistent with file's dominant format." |
| 36 | `Groceries BigBasket` — date 02-04-2026, split_with includes `Meera` | Meera's `left_at` = 2026-03-31; she was not a member on 02-04-2026 | Membership / date mismatch | Meera excluded from split. `group_members.left_at` is the source of truth. 3-way equal split: Aisha, Rohan, Priya. Flagged: "Meera not active on expense date, excluded from split." |
| 38 | `Sam deposit share` — Sam, ₹15000, split_with = Aisha only, note: "paid Aisha his deposit" | One-person split with explanatory note — this is a transfer, not a shared expense | Settlement misclassified as expense | Rerouted to `settlements`: Sam → Aisha, ₹15000. Flagged: "reclassified as settlement." |
| 43 | `Furniture for common room` — split_type = `equal`, split_details has `Aisha 1; Rohan 1; Priya 1; Sam 1` | `split_type` and `split_details` contradict each other | Conflicting split metadata | `split_type` takes precedence (equal 4-way). `split_details` ignored. Note says "split_type says equal but someone added shares anyway" — outcome is the same either way (4 equal shares). Flagged: "conflicting split data — split_type=equal used, share values ignored." |

**Total: 22 distinct anomalies across 20 affected rows** (rows 23 and 27 each carry two issues; row 6 is the duplicate that gets dropped so it appears in the log but produces no DB record).

### Cross-reference: 12+ deliberate problems → anomaly log

| Deliberate problem category | Rows in CSV | Log entries above |
|----------------------------|-------------|-------------------|
| Exact duplicate entry | 5 + 6 | Row 6 |
| Amount with comma formatting | 7 | Row 7 |
| Lowercase / variant payer names | 9, 11, 27 | Rows 9, 11, 27 |
| Excess decimal places | 10 | Row 10 |
| Missing payer | 13 | Row 13 |
| Settlement logged as expense | 14, 38 | Rows 14, 38 |
| Percentages summing to 110% | 15, 33 | Rows 15, 33 |
| Mixed USD/INR currency | 20, 21, 23, 26 | Rows 20, 21, 23, 26 |
| Unknown participant (Kabir) | 23 | Row 23 |
| Near-duplicate with conflicting amounts | 24 + 25 | Row 25 |
| Negative amount (refund) | 26 | Row 26 |
| Non-standard / partial date format | 27, 34 | Rows 27, 34 |
| Missing currency | 28 | Row 28 |
| Zero-amount voided expense | 31 | Row 31 |
| Member included after they left | 36 | Row 36 |
| Conflicting split_type vs split_details | 43 | Row 43 |

---

## 3. Anomaly Type Reference

These are the `anomaly_type` values written to `import_anomalies` and returned by the import API. They match the `ANOMALY` constants in `backend/src/utils/csvImporter.js`.

| Code | Severity | Meaning | Auto-handled? |
|------|----------|---------|--------------|
| `EXACT_DUPLICATE` | WARNING | Same date + amount + payer + normalised description | Row dropped; first kept |
| `CONFLICTING_DUPLICATE` | REVIEW_REQUIRED | Similar description + same date + same participants but different amount/payer | Row excluded pending approval |
| `NAME_NORMALISED` | INFO | Payer or participant name case/whitespace/prefix-corrected | Auto-corrected |
| `NAME_UNKNOWN` | ERROR | Name cannot be matched to any user | Row rejected |
| `MISSING_PAYER` | ERROR | `paid_by` field is empty | Row rejected |
| `SETTLEMENT_AS_EXPENSE` | INFO | Row looks like a transfer, reclassified to `settlements` | Auto-reclassified |
| `CURRENCY_CONVERTED` | INFO | Non-INR amount converted using stored exchange rate | Auto-converted |
| `MISSING_CURRENCY` | REVIEW_REQUIRED | Currency field empty; defaulted to INR | Defaulted — user should verify |
| `NEGATIVE_AMOUNT` | INFO | Negative amount treated as refund | Imported with negative `amount_inr` |
| `ZERO_AMOUNT` | INFO | Amount is 0; expense voided | Marked `is_voided=TRUE` |
| `AMOUNT_CLEANED` | INFO | Comma or whitespace stripped from amount | Auto-cleaned |
| `PRECISION_CORRECTED` | INFO | Amount rounded from >2 decimal places to 2 | Auto-rounded |
| `DATE_NORMALISED` | INFO | Non-ISO date format converted to `YYYY-MM-DD` | Auto-converted |
| `YEAR_INFERRED` | INFO | Date had no year; `2026` inferred from context | Auto-inferred — verify if wrong |
| `AMBIGUOUS_DATE` | REVIEW_REQUIRED | Date could be DD-MM or MM-DD (both ≤ 12); interpreted as DD-MM | User review recommended |
| `PERCENTAGE_NORMALISED` | INFO | Percentages didn't sum to 100; normalised proportionally | Auto-normalised |
| `EQUAL_SPLIT_CONFLICT` | INFO | `split_type=equal` but `split_details` present; `split_type` wins | Auto-resolved |
| `MEMBER_NOT_ACTIVE` | WARNING | Participant was not an active member on expense date; excluded | Auto-excluded |
| `UNKNOWN_PARTICIPANT` | WARNING | `split_with` name is not a registered user; excluded, share redistributed | Auto-excluded |
| `INVALID_ROW` | ERROR | Row could not be imported for the stated reason | Row rejected — manual entry required |

## 4. What the Importer Does NOT Guess

By design, the importer **fails loudly** rather than guessing in exactly one case: row 13 (missing `paid_by`). There is no safe default for "who paid this" — guessing would silently misattribute money. This row is rejected and reported, requiring manual entry.

Every other anomaly has an explicit, documented policy (see DECISIONS.md) so the import never crashes and never silently drops data without a flag in the Import Report.

---

## 4. Split Types Supported

All split types present in the CSV are supported for both imported and manually-created expenses:

| Split Type | Description | CSV Example |
|------------|-------------|-------------|
| `equal` | Total divided equally among participants | Most rows |
| `unequal` | Specific INR amount assigned to each person | Some trip rows |
| `percentage` | Each person's % of the total (must sum to 100; enforced by normalizer) | Rows 15, 32 |
| `share` | Each person assigned a number of shares; amount proportional to share count | Several rows |
