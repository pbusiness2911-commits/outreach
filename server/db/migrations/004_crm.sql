-- CRM: people you have a relationship with. Cold leads stay in "leads" and are linked when promoted.
CREATE TABLE contacts (
  id                 SERIAL PRIMARY KEY,
  lead_id            INT UNIQUE REFERENCES leads(id) ON DELETE SET NULL,
  first_name         TEXT NOT NULL DEFAULT '',
  last_name          TEXT NOT NULL DEFAULT '',
  company            TEXT NOT NULL DEFAULT '',
  email              TEXT UNIQUE,
  phone              TEXT UNIQUE,
  timezone           TEXT,
  source             TEXT NOT NULL DEFAULT 'manual',
  tags               TEXT[] NOT NULL DEFAULT '{}',
  custom             JSONB NOT NULL DEFAULT '{}',
  sms_consent_at     TIMESTAMPTZ,
  sms_consent_source TEXT,
  sms_consent_text   TEXT,
  sms_opt_out_at     TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX contacts_created_idx ON contacts(created_at DESC);

ALTER TABLE messages ADD COLUMN contact_id INT REFERENCES contacts(id) ON DELETE SET NULL;
CREATE INDEX messages_contact_idx ON messages(contact_id, created_at);

CREATE TABLE custom_fields (
  id    SERIAL PRIMARY KEY,
  key   TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL
);

CREATE TABLE contact_activity (
  id         SERIAL PRIMARY KEY,
  contact_id INT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX contact_activity_idx ON contact_activity(contact_id, created_at DESC);

CREATE TABLE deal_stages (
  id       SERIAL PRIMARY KEY,
  name     TEXT NOT NULL,
  position INT NOT NULL,
  kind     TEXT NOT NULL DEFAULT 'open'
);
INSERT INTO deal_stages(name, position, kind) VALUES
  ('New lead', 0, 'open'), ('Contacted', 1, 'open'), ('Call booked', 2, 'open'), ('Proposal sent', 3, 'open'), ('Won', 4, 'won'), ('Lost', 5, 'lost');

CREATE TABLE deals (
  id         SERIAL PRIMARY KEY,
  contact_id INT REFERENCES contacts(id) ON DELETE SET NULL,
  title      TEXT NOT NULL,
  value      NUMERIC(12,2) NOT NULL DEFAULT 0,
  stage_id   INT NOT NULL REFERENCES deal_stages(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE tasks (
  id         SERIAL PRIMARY KEY,
  contact_id INT REFERENCES contacts(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  due_at     TIMESTAMPTZ,
  done_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE message_templates (
  id      SERIAL PRIMARY KEY,
  name    TEXT NOT NULL,
  channel TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  body    TEXT NOT NULL
);

CREATE TABLE sms_blasts (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  body         TEXT NOT NULL,
  audience_tag TEXT,
  status       TEXT NOT NULL DEFAULT 'draft',
  scheduled_at TIMESTAMPTZ,
  started_at   TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Written before sending, so a crash can never cause a double text
CREATE TABLE sms_messages (
  id          SERIAL PRIMARY KEY,
  contact_id  INT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  blast_id    INT REFERENCES sms_blasts(id) ON DELETE SET NULL,
  direction   TEXT NOT NULL,
  body        TEXT NOT NULL,
  status      TEXT NOT NULL,
  error       TEXT,
  our_number  TEXT,
  provider_id TEXT UNIQUE,
  read        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sms_messages_contact_idx ON sms_messages(contact_id, created_at);

CREATE TABLE sms_blast_recipients (
  id         SERIAL PRIMARY KEY,
  blast_id   INT NOT NULL REFERENCES sms_blasts(id) ON DELETE CASCADE,
  contact_id INT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  status     TEXT NOT NULL DEFAULT 'queued',
  error      TEXT,
  next_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (blast_id, contact_id)
);
CREATE INDEX sms_blast_queue_idx ON sms_blast_recipients(status, next_at);

CREATE TABLE calls (
  id            SERIAL PRIMARY KEY,
  contact_id    INT REFERENCES contacts(id) ON DELETE SET NULL,
  direction     TEXT NOT NULL,
  status        TEXT NOT NULL,
  their_number  TEXT NOT NULL,
  our_number    TEXT,
  duration      INT NOT NULL DEFAULT 0,
  recording_sid TEXT,
  provider_id   TEXT UNIQUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE automations (
  id             SERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  trigger        TEXT NOT NULL,
  trigger_filter TEXT NOT NULL DEFAULT '',
  steps          JSONB NOT NULL DEFAULT '[]',
  enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE automation_runs (
  id            SERIAL PRIMARY KEY,
  automation_id INT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  contact_id    INT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  steps         JSONB NOT NULL,
  step          INT NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active',
  detail        TEXT,
  context       JSONB NOT NULL DEFAULT '{}',
  next_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX automation_runs_due_idx ON automation_runs(status, next_at);

CREATE TABLE forms (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  slug         TEXT NOT NULL UNIQUE,
  kind         TEXT NOT NULL DEFAULT 'form',
  intro        TEXT NOT NULL DEFAULT '',
  fields       JSONB NOT NULL DEFAULT '[]',
  tag          TEXT NOT NULL DEFAULT '',
  ask_consent  BOOLEAN NOT NULL DEFAULT TRUE,
  thank_you    TEXT NOT NULL DEFAULT 'Thank you. We will be in touch soon.',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE form_submissions (
  id         SERIAL PRIMARY KEY,
  form_id    INT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  contact_id INT REFERENCES contacts(id) ON DELETE SET NULL,
  answers    JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE booking_pages (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  slug         TEXT NOT NULL UNIQUE,
  intro        TEXT NOT NULL DEFAULT '',
  duration     INT NOT NULL DEFAULT 30,
  buffer       INT NOT NULL DEFAULT 0,
  notice_hours INT NOT NULL DEFAULT 4,
  days_ahead   INT NOT NULL DEFAULT 21,
  timezone     TEXT NOT NULL DEFAULT 'America/New_York',
  days         INT[] NOT NULL DEFAULT '{1,2,3,4,5}',
  start_time   TEXT NOT NULL DEFAULT '09:00',
  end_time     TEXT NOT NULL DEFAULT '17:00',
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE appointments (
  id              SERIAL PRIMARY KEY,
  page_id         INT REFERENCES booking_pages(id) ON DELETE SET NULL,
  contact_id      INT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  starts_at       TIMESTAMPTZ NOT NULL,
  ends_at         TIMESTAMPTZ NOT NULL,
  status          TEXT NOT NULL DEFAULT 'booked',
  notes           TEXT NOT NULL DEFAULT '',
  google_event_id TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX appointments_time_idx ON appointments(starts_at);
