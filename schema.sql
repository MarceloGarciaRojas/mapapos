CREATE TABLE IF NOT EXISTS maps (
  store TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  document TEXT NOT NULL,
  updated INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS plans (
  store TEXT NOT NULL,
  image TEXT NOT NULL,
  part INTEGER NOT NULL,
  content TEXT NOT NULL,
  created INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (store, image, part)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS access_keys (
  digest TEXT PRIMARY KEY
);
