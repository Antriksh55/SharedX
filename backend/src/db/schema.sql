-- =============================================================================
-- Shared Expenses App — MySQL Schema
-- All tables use IF NOT EXISTS so migrate.js is idempotent.
-- =============================================================================

CREATE TABLE IF NOT EXISTS users (
  id            INT          PRIMARY KEY AUTO_INCREMENT,
  name          VARCHAR(100) NOT NULL UNIQUE,
  email         VARCHAR(150) UNIQUE,
  password_hash VARCHAR(255),
  created_at    TIMESTAMP    DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS `groups` (
  id         INT          PRIMARY KEY AUTO_INCREMENT,
  name       VARCHAR(100) NOT NULL,
  created_at TIMESTAMP    DEFAULT CURRENT_TIMESTAMP
);

-- Time-bounded membership: joined_at / left_at answer "was X in the group on date D?"
CREATE TABLE IF NOT EXISTS group_members (
  id        INT  PRIMARY KEY AUTO_INCREMENT,
  group_id  INT  NOT NULL,
  user_id   INT  NOT NULL,
  joined_at DATE NOT NULL,
  left_at   DATE NULL,          -- NULL = still active
  FOREIGN KEY (group_id) REFERENCES `groups`(id),
  FOREIGN KEY (user_id)  REFERENCES users(id)
);

-- Manual exchange rates — used for USD→INR conversion during import and expense creation
CREATE TABLE IF NOT EXISTS exchange_rates (
  id             INT           PRIMARY KEY AUTO_INCREMENT,
  currency_code  VARCHAR(3)    NOT NULL,
  rate_to_inr    DECIMAL(10,4) NOT NULL,
  effective_date DATE          NOT NULL
);

-- Expenses: original currency kept for traceability; amount_inr used for all balance maths
CREATE TABLE IF NOT EXISTS expenses (
  id           INT           PRIMARY KEY AUTO_INCREMENT,
  group_id     INT           NOT NULL,
  description  VARCHAR(255)  NOT NULL,
  paid_by      INT           NOT NULL,
  amount       DECIMAL(10,2) NOT NULL,      -- original amount in original currency
  currency     VARCHAR(3)    NOT NULL DEFAULT 'INR',
  amount_inr   DECIMAL(10,2) NOT NULL,      -- always in INR, used for balance calc
  expense_date DATE          NOT NULL,
  split_type   ENUM('equal','unequal','percentage','share') NOT NULL,
  notes        TEXT,
  is_voided    BOOLEAN       DEFAULT FALSE, -- TRUE = excluded from balances (zero-amount, dup, rejected)
  import_batch_id INT        NULL,          -- set when created via CSV import
  created_at   TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (group_id) REFERENCES `groups`(id),
  FOREIGN KEY (paid_by)  REFERENCES users(id)
);

-- One row per (expense, participant); share_value = raw % or share-unit (pre-normalisation)
CREATE TABLE IF NOT EXISTS expense_splits (
  id          INT           PRIMARY KEY AUTO_INCREMENT,
  expense_id  INT           NOT NULL,
  user_id     INT           NOT NULL,
  share_value DECIMAL(10,4) NULL,           -- raw value from CSV (for audit); NULL for equal
  amount_owed DECIMAL(10,2) NOT NULL,       -- final INR amount this user owes for this expense
  FOREIGN KEY (expense_id) REFERENCES expenses(id),
  FOREIGN KEY (user_id)    REFERENCES users(id)
);

-- Settlements: peer-to-peer transfers, NOT shared expenses
CREATE TABLE IF NOT EXISTS settlements (
  id           INT           PRIMARY KEY AUTO_INCREMENT,
  group_id     INT           NOT NULL,
  paid_by      INT           NOT NULL,  -- sender
  paid_to      INT           NOT NULL,  -- receiver
  amount       DECIMAL(10,2) NOT NULL,
  currency     VARCHAR(3)    NOT NULL DEFAULT 'INR',
  amount_inr   DECIMAL(10,2) NOT NULL,
  settled_date DATE          NOT NULL,
  notes        TEXT,
  import_batch_id INT        NULL,
  created_at   TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (group_id) REFERENCES `groups`(id),
  FOREIGN KEY (paid_by)  REFERENCES users(id),
  FOREIGN KEY (paid_to)  REFERENCES users(id)
);

-- Import batches — audit trail; one batch per CSV upload
CREATE TABLE IF NOT EXISTS import_batches (
  id          INT          PRIMARY KEY AUTO_INCREMENT,
  group_id    INT          NOT NULL,
  filename    VARCHAR(255),
  imported_at TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  imported_by INT          NOT NULL,
  status      ENUM('pending_review','approved','rejected') DEFAULT 'pending_review',
  FOREIGN KEY (group_id)    REFERENCES `groups`(id),
  FOREIGN KEY (imported_by) REFERENCES users(id)
);

-- One row per anomaly detected per CSV row — the Import Report
CREATE TABLE IF NOT EXISTS import_anomalies (
  id                     INT          PRIMARY KEY AUTO_INCREMENT,
  import_batch_id        INT          NOT NULL,
  row_number             INT          NOT NULL,
  raw_row                TEXT         NOT NULL,
  anomaly_type           VARCHAR(50)  NOT NULL,  -- matches ANOMALY constants in csvImporter.js
  description            TEXT         NOT NULL,
  severity               VARCHAR(20)  NOT NULL DEFAULT 'WARNING',  -- INFO | WARNING | REVIEW_REQUIRED | ERROR
  suggested_action       TEXT,
  final_action           TEXT,                   -- filled in when batch is committed/rejected
  approved_by            INT          NULL,       -- user who approved (Meera's gate)
  approved_at            TIMESTAMP    NULL,
  resolved_expense_id    INT          NULL,
  resolved_settlement_id INT          NULL,
  FOREIGN KEY (import_batch_id) REFERENCES import_batches(id)
);

-- User aliases — alternative name spellings that should map to a canonical user
-- Populated during import when a name is normalised; useful for future imports
CREATE TABLE IF NOT EXISTS user_aliases (
  id          INT          PRIMARY KEY AUTO_INCREMENT,
  user_id     INT          NOT NULL,
  alias       VARCHAR(100) NOT NULL UNIQUE,
  created_at  TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
