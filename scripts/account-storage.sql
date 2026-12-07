CREATE SCHEMA IF NOT EXISTS timetable;
REVOKE ALL ON SCHEMA timetable FROM PUBLIC;
CREATE TABLE IF NOT EXISTS timetable.account_snapshots (
    account_key text NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    updated_at timestamptz NOT NULL,
    saved_at timestamptz NOT NULL DEFAULT now(),
    device text,
    payload jsonb NOT NULL,
    PRIMARY KEY (account_key, version)
);
REVOKE ALL ON timetable.account_snapshots FROM PUBLIC;
