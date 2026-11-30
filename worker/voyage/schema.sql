CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, device_hash TEXT UNIQUE NOT NULL, consent_hash TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
  owner TEXT NOT NULL, id TEXT NOT NULL, brief TEXT NOT NULL, state TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0, approved INTEGER, feedback TEXT, created INTEGER NOT NULL,
  PRIMARY KEY(owner,id)
);
CREATE TABLE IF NOT EXISTS drafts (
  owner TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, digest TEXT NOT NULL, content TEXT NOT NULL,
  PRIMARY KEY(owner,id,version)
);
CREATE TABLE IF NOT EXISTS request_options (
  owner TEXT NOT NULL, id TEXT NOT NULL, reference_text TEXT NOT NULL DEFAULT '', reviewer_grant TEXT,
  PRIMARY KEY(owner,id), FOREIGN KEY(owner,id) REFERENCES requests(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS owner_review_cards (
  owner TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, reviewer_grant TEXT NOT NULL,
  handle TEXT NOT NULL UNIQUE, decision TEXT, owner_reply TEXT,
  PRIMARY KEY(owner,id,version,reviewer_grant),
  FOREIGN KEY(owner,id,version) REFERENCES drafts(owner,id,version) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS character_review_requests (
  owner TEXT NOT NULL, id TEXT NOT NULL,
  PRIMARY KEY(owner,id), FOREIGN KEY(owner,id) REFERENCES requests(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS character_reviews (
  owner TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
  decision TEXT NOT NULL, feedback TEXT NOT NULL, start_date TEXT, end_date TEXT,
  PRIMARY KEY(owner,id,version), FOREIGN KEY(owner,id,version) REFERENCES drafts(owner,id,version) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS voyage_amendments (
  owner TEXT NOT NULL, id TEXT NOT NULL, parent_id TEXT NOT NULL, parent_digest TEXT NOT NULL,
  stop_index INTEGER NOT NULL,
  PRIMARY KEY(owner,id), UNIQUE(owner,parent_id,parent_digest,stop_index),
  FOREIGN KEY(owner,id) REFERENCES requests(owner,id) ON DELETE CASCADE,
  FOREIGN KEY(owner,parent_id) REFERENCES requests(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS voyage_amendment_progress (
  owner TEXT NOT NULL, id TEXT NOT NULL, stop_index INTEGER NOT NULL, action TEXT NOT NULL, branch_choice TEXT,
  PRIMARY KEY(owner,id,stop_index), FOREIGN KEY(owner,id) REFERENCES voyage_amendments(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS voyage_transfer_receipts (
  owner TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, outcome TEXT NOT NULL,
  PRIMARY KEY(owner,id,version), FOREIGN KEY(owner,id,version) REFERENCES drafts(owner,id,version) ON DELETE CASCADE
);
-- A prior dated character response proves the owner had already passed the first edition.
UPDATE requests SET state='character_review' WHERE state='draft' AND EXISTS (
  SELECT 1 FROM character_reviews c WHERE c.owner=requests.owner AND c.id=requests.id
  AND c.version < requests.version AND c.decision='return'
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL,
  old_secret TEXT, rotate_until INTEGER, expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS subscription_owner ON subscriptions(owner,expires);
CREATE TABLE IF NOT EXISTS subscription_grants (
  sub TEXT PRIMARY KEY REFERENCES subscriptions(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, request_id TEXT NOT NULL, created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_owner ON events(owner,created);
CREATE TABLE IF NOT EXISTS deliveries (
  event TEXT NOT NULL, sub TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0, status INTEGER, received INTEGER,
  PRIMARY KEY(event,sub)
);
CREATE INDEX IF NOT EXISTS retry_delivery ON deliveries(lease_until) WHERE received IS NULL AND attempts<12;
