-- Newsletter: people who signed up (kept apart from cold-outreach leads)
CREATE TABLE subscribers (
  id               SERIAL PRIMARY KEY,
  email            TEXT NOT NULL UNIQUE,          -- always lower-case
  first_name       TEXT NOT NULL DEFAULT '',
  last_name        TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT 'active', -- pending (awaiting confirmation) | active | unsubscribed | bounced
  source           TEXT NOT NULL DEFAULT 'manual', -- manual | import | form
  tags             TEXT[] NOT NULL DEFAULT '{}',
  confirmed_at     TIMESTAMPTZ,
  unsubscribed_at  TIMESTAMPTZ,
  unsubscribed_issue_id INT,                       -- the issue whose unsubscribe link was used
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX subscribers_status_idx ON subscribers(status);

CREATE TABLE newsletter_issues (
  id            SERIAL PRIMARY KEY,
  subject       TEXT NOT NULL DEFAULT '',
  preview_text  TEXT NOT NULL DEFAULT '',          -- the grey line inboxes show after the subject
  body          TEXT NOT NULL DEFAULT '',          -- markdown
  status        TEXT NOT NULL DEFAULT 'draft',     -- draft | scheduled | sending | paused | sent
  audience_tag  TEXT,                              -- null = every active subscriber
  scheduled_at  TIMESTAMPTZ,
  started_at    TIMESTAMPTZ,
  completed_at  TIMESTAMPTZ,
  slug          TEXT UNIQUE,                       -- web address of the issue
  published     BOOLEAN NOT NULL DEFAULT TRUE,     -- listed on the public archive once sent
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per email. The row is written before sending, so a crash can never cause a double send.
CREATE TABLE newsletter_sends (
  id               SERIAL PRIMARY KEY,
  kind             TEXT NOT NULL DEFAULT 'issue',  -- issue | welcome | confirm
  issue_id         INT REFERENCES newsletter_issues(id) ON DELETE CASCADE,
  subscriber_id    INT NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
  mailbox_id       INT REFERENCES mailboxes(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'queued', -- queued | sending | unknown | sent | failed | bounced | skipped
  error            TEXT,
  rfc_message_id   TEXT,
  gmail_message_id TEXT,
  claimed_at       TIMESTAMPTZ,
  sent_at          TIMESTAMPTZ,
  opened_at        TIMESTAMPTZ,
  open_count       INT NOT NULL DEFAULT 0,
  clicked_at       TIMESTAMPTZ,
  click_count      INT NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX newsletter_sends_once ON newsletter_sends(issue_id, subscriber_id) WHERE issue_id IS NOT NULL;
CREATE INDEX newsletter_sends_queue ON newsletter_sends(status, id);
CREATE INDEX newsletter_sends_mailbox ON newsletter_sends(mailbox_id, sent_at);

CREATE TABLE newsletter_clicks (
  id         SERIAL PRIMARY KEY,
  send_id    INT NOT NULL REFERENCES newsletter_sends(id) ON DELETE CASCADE,
  issue_id   INT REFERENCES newsletter_issues(id) ON DELETE CASCADE,
  url        TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX newsletter_clicks_issue ON newsletter_clicks(issue_id);
