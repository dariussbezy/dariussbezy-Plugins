// Tables of the site. They live in the same D1 database as the plugin statistics, so every name
// starts with site_ (the statistics already use `users`, `reports`, `events`...).
//
// Reads are what the free plan limits (5 million rows a day for the whole account), so:
// counts are stored on the post instead of counted, author names are copied onto posts and
// comments instead of joined, and every list has an index that matches its ORDER BY.

export const SCHEMA = [
	`CREATE TABLE IF NOT EXISTS site_users (
		id TEXT PRIMARY KEY,
		username TEXT,
		name TEXT,
		avatar TEXT,
		created_at INTEGER NOT NULL,
		last_login INTEGER NOT NULL,
		banned INTEGER NOT NULL DEFAULT 0,
		posts INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS site_posts (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		type TEXT NOT NULL,
		title TEXT NOT NULL,
		body TEXT NOT NULL,
		plugin TEXT,
		meta TEXT,
		author_id TEXT NOT NULL,
		author_name TEXT,
		author_avatar TEXT,
		status TEXT NOT NULL,
		score INTEGER NOT NULL DEFAULT 0,
		comments INTEGER NOT NULL DEFAULT 0,
		pinned INTEGER NOT NULL DEFAULT 0,
		locked INTEGER NOT NULL DEFAULT 0,
		hidden INTEGER NOT NULL DEFAULT 0,
		duplicate_of INTEGER,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL,
		activity_at INTEGER NOT NULL,
		status_at INTEGER NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS site_posts_top ON site_posts (type, hidden, pinned DESC, score DESC, id DESC)`,
	`CREATE INDEX IF NOT EXISTS site_posts_new ON site_posts (type, hidden, pinned DESC, id DESC)`,
	`CREATE INDEX IF NOT EXISTS site_posts_active ON site_posts (type, hidden, pinned DESC, activity_at DESC)`,
	`CREATE INDEX IF NOT EXISTS site_posts_status ON site_posts (status, hidden, status_at DESC)`,
	`CREATE INDEX IF NOT EXISTS site_posts_plugin ON site_posts (plugin, hidden, score DESC)`,
	`CREATE INDEX IF NOT EXISTS site_posts_author ON site_posts (author_id, created_at)`,
	`CREATE TABLE IF NOT EXISTS site_votes (
		post_id INTEGER NOT NULL,
		user_id TEXT NOT NULL,
		at INTEGER NOT NULL,
		PRIMARY KEY (post_id, user_id)
	)`,
	`CREATE TABLE IF NOT EXISTS site_comments (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		post_id INTEGER NOT NULL,
		author_id TEXT,
		author_name TEXT,
		author_avatar TEXT,
		body TEXT NOT NULL,
		kind TEXT NOT NULL DEFAULT 'comment',
		answer INTEGER NOT NULL DEFAULT 0,
		hidden INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS site_comments_post ON site_comments (post_id, id)`,
	`CREATE INDEX IF NOT EXISTS site_comments_author ON site_comments (author_id, created_at)`,
	// Full-text search for "is this already reported?" while someone types a title.
	`CREATE VIRTUAL TABLE IF NOT EXISTS site_posts_fts USING fts5(title, body, content='site_posts', content_rowid='id')`,
	`CREATE TRIGGER IF NOT EXISTS site_posts_fts_add AFTER INSERT ON site_posts BEGIN
		INSERT INTO site_posts_fts (rowid, title, body) VALUES (NEW.id, NEW.title, NEW.body);
	END`,
	`CREATE TRIGGER IF NOT EXISTS site_posts_fts_remove AFTER DELETE ON site_posts BEGIN
		INSERT INTO site_posts_fts (site_posts_fts, rowid, title, body) VALUES ('delete', OLD.id, OLD.title, OLD.body);
	END`,
	`CREATE TRIGGER IF NOT EXISTS site_posts_fts_change AFTER UPDATE OF title, body ON site_posts BEGIN
		INSERT INTO site_posts_fts (site_posts_fts, rowid, title, body) VALUES ('delete', OLD.id, OLD.title, OLD.body);
		INSERT INTO site_posts_fts (rowid, title, body) VALUES (NEW.id, NEW.title, NEW.body);
	END`,
]

export const TYPES = ['suggestion', 'bug', 'conflict']

export const STATUSES = {
	suggestion: ['open', 'review', 'planned', 'progress', 'testing', 'done', 'declined', 'duplicate'],
	bug: ['open', 'confirmed', 'progress', 'testing', 'done', 'cantrepro', 'wontfix', 'duplicate'],
	conflict: ['open', 'confirmed', 'progress', 'testing', 'done', 'cantrepro', 'wontfix', 'duplicate'],
}

/** Statuses shown on the roadmap, in column order. */
export const ROADMAP = ['planned', 'progress', 'testing', 'done']
