-- Facebook, Instagram and WhatsApp conversations. Social accounts often share no phone or email, so they are linked to a contact by hand.
CREATE TABLE social_threads (
  id          SERIAL PRIMARY KEY,
  channel     TEXT NOT NULL,
  external_id TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  contact_id  INT REFERENCES contacts(id) ON DELETE SET NULL,
  last_in_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (channel, external_id)
);
CREATE TABLE social_messages (
  id          SERIAL PRIMARY KEY,
  thread_id   INT NOT NULL REFERENCES social_threads(id) ON DELETE CASCADE,
  direction   TEXT NOT NULL,
  body        TEXT NOT NULL,
  status      TEXT NOT NULL,
  error       TEXT,
  provider_id TEXT UNIQUE,
  read        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX social_messages_thread_idx ON social_messages(thread_id, id);
