CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One row per shared walk. person and walk_key are hashes; no GPS points are stored.
CREATE TABLE contributions (
  person TEXT NOT NULL,
  account_day INTEGER NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  walk_key TEXT NOT NULL,
  week TEXT NOT NULL,
  trail_ids TEXT NOT NULL,
  cell_x INTEGER NOT NULL,
  cell_y INTEGER NOT NULL,
  slot INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (person, walk_key)
);
