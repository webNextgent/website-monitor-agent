CREATE TABLE IF NOT EXISTS websites (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS runs (
  id BIGSERIAL PRIMARY KEY,
  run_type TEXT NOT NULL CHECK (run_type IN ('daily', 'manual')),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  total INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  healthy INTEGER NOT NULL DEFAULT 0,
  warning INTEGER NOT NULL DEFAULT 0,
  critical INTEGER NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  notification_sent BOOLEAN NOT NULL DEFAULT FALSE,
  local_run_date TEXT
);

CREATE TABLE IF NOT EXISTS checks (
  id BIGSERIAL PRIMARY KEY,
  run_id BIGINT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  website_id BIGINT NOT NULL REFERENCES websites(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'healthy', 'warning', 'critical')),
  attempts INTEGER NOT NULL DEFAULT 0,
  scheduled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  locked_at TIMESTAMPTZ,
  locked_by TEXT,
  homepage_status_code INTEGER,
  load_time_ms INTEGER,
  ssl_valid BOOLEAN,
  desktop_contact_status TEXT,
  desktop_news_status TEXT,
  mobile_contact_status TEXT,
  mobile_news_status TEXT,
  desktop_contact_url TEXT,
  desktop_news_url TEXT,
  mobile_contact_url TEXT,
  mobile_news_url TEXT,
  error_summary TEXT,
  screenshot_paths JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_result JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE(run_id, website_id)
);

CREATE INDEX IF NOT EXISTS idx_websites_active ON websites(active);
CREATE INDEX IF NOT EXISTS idx_checks_queue ON checks(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_checks_run ON checks(run_id);
CREATE INDEX IF NOT EXISTS idx_checks_website ON checks(website_id, finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_started ON runs(started_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO settings(key, value) VALUES
  ('daily_time', '02:00'),
  ('timezone', 'Asia/Dhaka'),
  ('last_daily_local_date', ''),
  ('instant_alerts', 'true')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION enforce_website_limit() RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(500001);
  IF (SELECT COUNT(*) FROM websites) >= 500 THEN
    RAISE EXCEPTION 'Website limit reached. Maximum 500 websites are allowed.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS websites_limit_trigger ON websites;
CREATE TRIGGER websites_limit_trigger
BEFORE INSERT ON websites
FOR EACH ROW EXECUTE FUNCTION enforce_website_limit();
