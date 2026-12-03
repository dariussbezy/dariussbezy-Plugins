// Tables of the site. Every name starts with site_, so they never clash with other tables in the
// same D1 database.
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

/** Tables added after the first version. */
SCHEMA.push(
	// People who get a notification when a post gets a comment or a new status.
	`CREATE TABLE IF NOT EXISTS site_follows (post_id INTEGER NOT NULL, user_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (post_id, user_id))`,
	`CREATE TABLE IF NOT EXISTS site_notifications (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		user_id TEXT NOT NULL,
		post_id INTEGER,
		comment_id INTEGER,
		kind TEXT NOT NULL,
		actor_name TEXT,
		actor_avatar TEXT,
		title TEXT,
		text TEXT,
		read INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS site_notifications_user ON site_notifications (user_id, id)`,
	`CREATE INDEX IF NOT EXISTS site_notifications_unread ON site_notifications (user_id, read)`,
	`CREATE TABLE IF NOT EXISTS site_reactions (
		comment_id INTEGER NOT NULL,
		user_id TEXT NOT NULL,
		emoji TEXT NOT NULL,
		post_id INTEGER NOT NULL,
		at INTEGER NOT NULL,
		PRIMARY KEY (comment_id, user_id, emoji)
	)`,
	`CREATE INDEX IF NOT EXISTS site_reactions_post ON site_reactions (post_id)`,
	// Banners the owner puts on a plugin, like "broken on Discord 261, fix in testing".
	`CREATE TABLE IF NOT EXISTS site_issues (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		plugin TEXT NOT NULL,
		text TEXT NOT NULL,
		severity TEXT NOT NULL,
		post_id INTEGER,
		active INTEGER NOT NULL DEFAULT 1,
		created_at INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS site_polls (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		question TEXT NOT NULL,
		options TEXT NOT NULL,
		total INTEGER NOT NULL DEFAULT 0,
		closed INTEGER NOT NULL DEFAULT 0,
		closes_at INTEGER,
		created_at INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS site_poll_votes (poll_id INTEGER NOT NULL, user_id TEXT NOT NULL, choice INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (poll_id, user_id))`,
	`CREATE TABLE IF NOT EXISTS site_poll_counts (poll_id INTEGER NOT NULL, choice INTEGER NOT NULL, votes INTEGER NOT NULL, PRIMARY KEY (poll_id, choice))`,
	// Applications to test new versions; approved testers get the testing repository link.
	`CREATE TABLE IF NOT EXISTS site_testers (
		user_id TEXT PRIMARY KEY,
		name TEXT,
		username TEXT,
		avatar TEXT,
		platform TEXT NOT NULL,
		device TEXT,
		uses TEXT,
		why TEXT NOT NULL,
		status TEXT NOT NULL,
		note TEXT,
		created_at INTEGER NOT NULL,
		decided_at INTEGER
	)`,
	`CREATE INDEX IF NOT EXISTS site_testers_status ON site_testers (status, created_at DESC)`,
)

/** Columns added after the first version, per table. */
export const COLUMNS = {
	// roadmap_only: added from the Roadmap page by the owner, so it is not a suggestion or a report.
	site_posts: { released_in: 'TEXT', credited: 'INTEGER NOT NULL DEFAULT 0', roadmap_only: 'INTEGER NOT NULL DEFAULT 0', guest_key: 'TEXT' },
	site_comments: { edited_at: 'INTEGER', reply_to: 'INTEGER', reply_name: 'TEXT', reply_excerpt: 'TEXT' },
	site_users: {
		shipped: 'INTEGER NOT NULL DEFAULT 0',
		confirmed: 'INTEGER NOT NULL DEFAULT 0',
		comments: 'INTEGER NOT NULL DEFAULT 0',
	},
}

/** Indexes on columns added later, created once the columns exist. */
export const LATE_INDEXES = [
	`CREATE INDEX IF NOT EXISTS site_posts_released ON site_posts (released_in)`,
	`CREATE INDEX IF NOT EXISTS site_posts_guest ON site_posts (guest_key, created_at)`,
]

/** pending, then approved or declined; approved can be removed later. */
export const TESTER_STATUSES = ['pending', 'approved', 'declined', 'removed']

export const REACTIONS = ['👍', '❤️', '😂', '🎉', '👀', '🙏']

export const TYPES = ['suggestion', 'bug', 'conflict']

export const STATUSES = {
	suggestion: ['open', 'review', 'planned', 'progress', 'testing', 'done', 'declined', 'duplicate'],
	bug: ['open', 'confirmed', 'progress', 'testing', 'done', 'cantrepro', 'wontfix', 'duplicate'],
	conflict: ['open', 'confirmed', 'progress', 'testing', 'done', 'cantrepro', 'wontfix', 'duplicate'],
}

/** Statuses shown on the roadmap, in column order. */
export const ROADMAP = ['planned', 'progress', 'testing', 'done']
