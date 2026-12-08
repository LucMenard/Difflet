//! What LeafDiff keeps of its own, in SQLite in its data folder: which local clone holds each repository, a few
//! settings, the question asked about each item of a pull request, and the findings you dismissed. Findings and
//! questions themselves stay in Sprocket. Migrations are numbered by `user_version`, as in Sprocket.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::error::{AppError, Result};
use crate::forge::{Connector, Kind};

const MIGRATIONS: &[&str] = &[
    // 1: repositories mapped to a clone, settings, the question per item, dismissed findings
    r#"
    CREATE TABLE repos (
        repo    TEXT PRIMARY KEY COLLATE NOCASE,
        folder  TEXT NOT NULL
    );
    CREATE TABLE settings (
        key    TEXT PRIMARY KEY,
        value  TEXT NOT NULL
    );
    CREATE TABLE questions (
        pr_key       TEXT NOT NULL,
        item         TEXT NOT NULL,
        question_id  TEXT NOT NULL,
        at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        PRIMARY KEY (pr_key, item)
    );
    CREATE TABLE dismissed (
        pr_key   TEXT NOT NULL,
        finding  TEXT NOT NULL,
        reason   TEXT,
        at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        PRIMARY KEY (pr_key, finding)
    );
    "#,
    // 2: connectors (several hosts and accounts); clones belong to one. The clones linked before are dropped, and the
    // questions and dismissals keyed the old way are left behind: all were github.com's, from the version before
    // connectors, which never got further than its first sign-in
    r#"
    CREATE TABLE connectors (
        id        TEXT PRIMARY KEY,
        kind      TEXT NOT NULL,
        name      TEXT NOT NULL,
        web       TEXT NOT NULL,
        login     TEXT NOT NULL,
        position  INTEGER NOT NULL
    );
    CREATE TABLE clones (
        connector  TEXT NOT NULL REFERENCES connectors (id) ON DELETE CASCADE,
        repo       TEXT NOT NULL COLLATE NOCASE,
        folder     TEXT NOT NULL,
        PRIMARY KEY (connector, repo)
    );
    DROP TABLE repos;
    "#,
    // 3: your review's draft comments, kept here until you send the review: on a line of the pull request's version
    // (or on none, for the review's text), from a finding or not
    r#"
    CREATE TABLE drafts (
        id       INTEGER PRIMARY KEY,
        pr_key   TEXT NOT NULL,
        path     TEXT,
        line     INTEGER,
        body     TEXT NOT NULL,
        finding  TEXT,
        at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX drafts_by_pr ON drafts (pr_key);
    "#,
    // 4: where a draft sits in the base version too: GitLab places a comment on an unchanged line by both numbers, and
    // on a renamed file by its old path
    r#"
    ALTER TABLE drafts ADD COLUMN old_line INTEGER;
    ALTER TABLE drafts ADD COLUMN old_path TEXT;
    "#,
    // 5: a draft on a removed line (`side` old) or on a range of lines (from `start_line`), and the files you marked
    // as viewed, with a mark of their diff so a file that changed is to view again
    r#"
    ALTER TABLE drafts ADD COLUMN side TEXT NOT NULL DEFAULT 'new';
    ALTER TABLE drafts ADD COLUMN start_line INTEGER;
    ALTER TABLE drafts ADD COLUMN start_side TEXT;
    CREATE TABLE viewed (
        pr_key  TEXT NOT NULL,
        path    TEXT NOT NULL,
        mark    TEXT NOT NULL,
        PRIMARY KEY (pr_key, path)
    );
    "#,
    // 6: the fix going on or waiting on a pull request (one at a time): Sprocket's run, the commit the checkout was
    // at when it started, and what it fixes
    r#"
    CREATE TABLE fixes (
        pr_key    TEXT PRIMARY KEY,
        run_id    TEXT,
        base_sha  TEXT NOT NULL,
        item      TEXT NOT NULL,
        title     TEXT NOT NULL,
        at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    "#,
    // 7: the Sprocket runs LeafDiff started on each pull request, as last seen, and each pull request's local status:
    // set by hand, and the head at which you last published a review
    r#"
    CREATE TABLE runs (
        run_id         TEXT PRIMARY KEY,
        pr_key         TEXT NOT NULL,
        kind           TEXT NOT NULL,
        state          TEXT,
        finding_count  INTEGER,
        started_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX runs_by_pr ON runs (pr_key, started_at);
    CREATE TABLE statuses (
        pr_key          TEXT PRIMARY KEY,
        manual          TEXT,
        published_head  TEXT,
        published_at    TEXT
    );
    "#,
    // 8: a change asked to be pushed when its agent is done (Ask for a change, on the pull request's branch): where
    // it goes, whether the pull request is yours, and how the push went
    r#"
    ALTER TABLE fixes ADD COLUMN push_when_done INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE fixes ADD COLUMN connector TEXT;
    ALTER TABLE fixes ADD COLUMN repo TEXT;
    ALTER TABLE fixes ADD COLUMN number INTEGER;
    ALTER TABLE fixes ADD COLUMN mine INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE fixes ADD COLUMN push_note TEXT;
    ALTER TABLE fixes ADD COLUMN pushed_sha TEXT;
    "#,
];

/// The settings the interface may read and write
const SETTINGS: &[&str] = &["reviewWorkflow", "explainAgent", "fixWorkflow"];

pub struct Db(pub Mutex<Connection>);

fn failed(e: rusqlite::Error) -> AppError {
    AppError::new("storage", e.to_string())
}

pub fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let current: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
        conn.execute_batch(&format!("BEGIN; {sql}; PRAGMA user_version = {}; COMMIT;", i + 1))?;
    }
    Ok(())
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        let mut conn = Connection::open(path).map_err(failed)?;
        migrate(&mut conn).map_err(failed)?;
        Ok(Self(Mutex::new(conn)))
    }

    #[cfg(test)]
    pub fn memory() -> Self {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        Self(Mutex::new(conn))
    }

    pub(crate) fn with<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T> {
        let conn = self.0.lock().unwrap_or_else(|e| e.into_inner());
        f(&conn).map_err(failed)
    }

    pub fn connectors(&self) -> Result<Vec<Connector>> {
        self.with(|c| {
            let mut stmt = c.prepare("SELECT id, kind, name, web, login FROM connectors ORDER BY position, rowid")?;
            stmt.query_map([], connector_from)?.collect()
        })
    }

    pub fn connector(&self, id: &str) -> Result<Option<Connector>> {
        self.with(|c| c.query_row("SELECT id, kind, name, web, login FROM connectors WHERE id = ?1", [id], connector_from).optional())
    }

    pub fn add_connector(&self, k: &Connector) -> Result<()> {
        self.with(|c| {
            c.execute(
                "INSERT INTO connectors (id, kind, name, web, login, position)
                 VALUES (?1, ?2, ?3, ?4, ?5, (SELECT COALESCE(MAX(position), 0) + 1 FROM connectors))",
                params![k.id, k.kind.as_str(), k.name, k.web, k.login],
            )
            .map(drop)
        })
    }

    pub fn remove_connector(&self, id: &str) -> Result<()> {
        self.with(|c| {
            c.execute("DELETE FROM clones WHERE connector = ?1", [id])?;
            c.execute("DELETE FROM connectors WHERE id = ?1", [id]).map(drop)
        })
    }

    pub fn clone_of(&self, connector: &str, repo: &str) -> Result<Option<String>> {
        self.with(|c| c.query_row("SELECT folder FROM clones WHERE connector = ?1 AND repo = ?2", [connector, repo], |r| r.get(0)).optional())
    }

    pub fn repos(&self) -> Result<Vec<RepoFolder>> {
        self.with(|c| {
            let mut stmt = c.prepare("SELECT connector, repo, folder FROM clones ORDER BY connector, repo")?;
            stmt.query_map([], |r| Ok(RepoFolder { connector: r.get(0)?, repo: r.get(1)?, folder: r.get(2)? }))?.collect()
        })
    }

    pub fn set_repo(&self, connector: &str, repo: &str, folder: &str) -> Result<()> {
        self.with(|c| {
            c.execute("INSERT OR REPLACE INTO clones (connector, repo, folder) VALUES (?1, ?2, ?3)", params![connector, repo, folder]).map(drop)
        })
    }

    pub fn remove_repo(&self, connector: &str, repo: &str) -> Result<()> {
        self.with(|c| c.execute("DELETE FROM clones WHERE connector = ?1 AND repo = ?2", [connector, repo]).map(drop))
    }

    pub fn questions(&self, pr_key: &str) -> Result<HashMap<String, String>> {
        self.with(|c| {
            let mut stmt = c.prepare("SELECT item, question_id FROM questions WHERE pr_key = ?1")?;
            stmt.query_map([pr_key], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
        })
    }

    pub fn set_question(&self, pr_key: &str, item: &str, question_id: &str) -> Result<()> {
        self.with(|c| {
            c.execute(
                "INSERT OR REPLACE INTO questions (pr_key, item, question_id) VALUES (?1, ?2, ?3)",
                params![pr_key, item, question_id],
            )
            .map(drop)
        })
    }

    pub fn dismissed(&self, pr_key: &str) -> Result<HashMap<String, Option<String>>> {
        self.with(|c| {
            let mut stmt = c.prepare("SELECT finding, reason FROM dismissed WHERE pr_key = ?1")?;
            stmt.query_map([pr_key], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
        })
    }

    pub fn dismiss(&self, pr_key: &str, finding: &str, reason: Option<&str>) -> Result<()> {
        self.with(|c| {
            c.execute(
                "INSERT OR REPLACE INTO dismissed (pr_key, finding, reason) VALUES (?1, ?2, ?3)",
                params![pr_key, finding, reason],
            )
            .map(drop)
        })
    }

    pub fn undismiss(&self, pr_key: &str, finding: &str) -> Result<()> {
        self.with(|c| c.execute("DELETE FROM dismissed WHERE pr_key = ?1 AND finding = ?2", [pr_key, finding]).map(drop))
    }

    pub fn drafts(&self, pr_key: &str) -> Result<Vec<Draft>> {
        self.with(|c| {
            let mut stmt =
                c.prepare("SELECT id, path, line, body, finding, old_line, old_path, side, start_line, start_side FROM drafts WHERE pr_key = ?1 ORDER BY path, line, id")?;
            stmt.query_map([pr_key], draft_from)?.collect()
        })
    }

    /// The draft already made from a finding, so posting it twice makes one
    pub fn draft_of_finding(&self, pr_key: &str, finding: &str) -> Result<Option<Draft>> {
        self.with(|c| {
            c.query_row(
                "SELECT id, path, line, body, finding, old_line, old_path, side, start_line, start_side FROM drafts WHERE pr_key = ?1 AND finding = ?2",
                [pr_key, finding],
                draft_from,
            )
            .optional()
        })
    }

    pub fn add_draft(&self, pr_key: &str, d: &Draft) -> Result<i64> {
        let n = |l: Option<u64>| l.and_then(|l| i64::try_from(l).ok());
        self.with(|c| {
            c.execute(
                "INSERT INTO drafts (pr_key, path, line, body, finding, old_line, old_path, side, start_line, start_side)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![pr_key, d.path, n(d.line), d.body, d.finding, n(d.old_line), d.old_path, d.side.as_str(), n(d.start_line), d.start_side.map(Side::as_str)],
            )?;
            Ok(c.last_insert_rowid())
        })
    }

    pub fn forget_question(&self, pr_key: &str, item: &str) -> Result<()> {
        self.with(|c| c.execute("DELETE FROM questions WHERE pr_key = ?1 AND item = ?2", [pr_key, item]).map(drop))
    }

    /// The files marked as viewed: `{path: mark of the diff viewed}`
    pub fn viewed(&self, pr_key: &str) -> Result<HashMap<String, String>> {
        self.with(|c| {
            let mut stmt = c.prepare("SELECT path, mark FROM viewed WHERE pr_key = ?1")?;
            stmt.query_map([pr_key], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
        })
    }

    pub fn set_viewed(&self, pr_key: &str, path: &str, mark: Option<&str>) -> Result<()> {
        self.with(|c| match mark {
            Some(mark) => c.execute("INSERT OR REPLACE INTO viewed (pr_key, path, mark) VALUES (?1, ?2, ?3)", params![pr_key, path, mark]).map(drop),
            None => c.execute("DELETE FROM viewed WHERE pr_key = ?1 AND path = ?2", [pr_key, path]).map(drop),
        })
    }

    /// Removes the drafts sent, in one go
    pub fn remove_drafts(&self, pr_key: &str, ids: &[i64]) -> Result<()> {
        self.with(|c| {
            let tx = c.unchecked_transaction()?;
            for id in ids {
                tx.execute("DELETE FROM drafts WHERE pr_key = ?1 AND id = ?2", params![pr_key, id])?;
            }
            tx.commit()
        })
    }

    /// Changes a draft's text; false when it isn't one of this pull request's
    pub fn set_draft(&self, pr_key: &str, id: i64, body: &str) -> Result<bool> {
        self.with(|c| c.execute("UPDATE drafts SET body = ?3 WHERE pr_key = ?1 AND id = ?2", params![pr_key, id, body]).map(|n| n > 0))
    }

    pub fn remove_draft(&self, pr_key: &str, id: i64) -> Result<()> {
        self.with(|c| c.execute("DELETE FROM drafts WHERE pr_key = ?1 AND id = ?2", params![pr_key, id]).map(drop))
    }

    /// The fix going on or waiting on a pull request
    pub fn fix(&self, pr_key: &str) -> Result<Option<Fix>> {
        self.with(|c| {
            c.query_row(
                "SELECT run_id, base_sha, item, title, at, push_when_done, mine, push_note, pushed_sha FROM fixes WHERE pr_key = ?1",
                [pr_key],
                |r| {
                    Ok(Fix {
                        run_id: r.get(0)?,
                        base_sha: r.get(1)?,
                        item: r.get(2)?,
                        title: r.get(3)?,
                        at: r.get(4)?,
                        push_when_done: r.get(5)?,
                        mine: r.get(6)?,
                        push_note: r.get(7)?,
                        pushed_sha: r.get(8)?,
                    })
                },
            )
            .optional()
        })
    }

    /// Keeps the pull request's fix, or gives it its run once Sprocket has started it
    pub fn set_fix(&self, pr_key: &str, run_id: Option<&str>, base_sha: &str, item: &str, title: &str) -> Result<()> {
        self.with(|c| {
            c.execute(
                "INSERT INTO fixes (pr_key, run_id, base_sha, item, title) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (pr_key) DO UPDATE SET run_id = ?2, base_sha = ?3, item = ?4, title = ?5",
                params![pr_key, run_id, base_sha, item, title],
            )
            .map(drop)
        })
    }

    /// Whether LeafDiff pushes the fix itself once its agent is done, to that pull request; a new run starts clean
    pub fn set_fix_push(&self, pr_key: &str, push: Option<(&str, &str, u64, bool)>) -> Result<()> {
        self.with(|c| {
            let (connector, repo, number, mine) = match push {
                Some((connector, repo, number, mine)) => (Some(connector), Some(repo), Some(number as i64), mine),
                None => (None, None, None, false),
            };
            c.execute(
                "UPDATE fixes SET push_when_done = ?2, connector = ?3, repo = ?4, number = ?5, mine = ?6, push_note = NULL, pushed_sha = NULL WHERE pr_key = ?1",
                params![pr_key, push.is_some(), connector, repo, number, mine],
            )
            .map(drop)
        })
    }

    /// How the automatic push went: why it didn't happen, or the commit it pushed
    pub fn set_fix_pushed(&self, pr_key: &str, note: Option<&str>, sha: Option<&str>) -> Result<()> {
        self.with(|c| c.execute("UPDATE fixes SET push_note = ?2, pushed_sha = ?3 WHERE pr_key = ?1", params![pr_key, note, sha]).map(drop))
    }

    /// The changes to push by themselves whose agent is done, with how its run ended
    pub fn fixes_to_push(&self) -> Result<Vec<ToPush>> {
        self.with(|c| {
            let mut stmt = c.prepare(
                "SELECT f.pr_key, f.connector, f.repo, f.number, r.state FROM fixes f JOIN runs r ON r.run_id = f.run_id
                 WHERE f.push_when_done = 1 AND f.push_note IS NULL AND f.pushed_sha IS NULL AND f.connector IS NOT NULL
                   AND r.state IS NOT NULL AND r.state NOT IN ('running', 'waiting')",
            )?;
            stmt.query_map([], |r| Ok(ToPush { pr_key: r.get(0)?, connector: r.get(1)?, repo: r.get(2)?, number: r.get::<_, i64>(3)? as u64, state: r.get(4)? }))?
                .collect()
        })
    }

    pub fn remove_fix(&self, pr_key: &str) -> Result<()> {
        self.with(|c| c.execute("DELETE FROM fixes WHERE pr_key = ?1", [pr_key]).map(drop))
    }

    pub fn settings(&self) -> Result<HashMap<String, String>> {
        self.with(|c| {
            let mut stmt = c.prepare("SELECT key, value FROM settings")?;
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
        })
    }

    pub fn set_setting(&self, key: &str, value: Option<&str>) -> Result<()> {
        if !SETTINGS.contains(&key) {
            return Err(AppError::invalid(format!("Unknown setting {key}")));
        }
        self.with(|c| match value {
            Some(value) => c.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)", params![key, value]).map(drop),
            None => c.execute("DELETE FROM settings WHERE key = ?1", [key]).map(drop),
        })
    }
}

fn connector_from(r: &rusqlite::Row) -> rusqlite::Result<Connector> {
    let kind: String = r.get(1)?;
    Ok(Connector {
        id: r.get(0)?,
        kind: Kind::parse(&kind).unwrap_or(Kind::Github),
        name: r.get(2)?,
        web: r.get(3)?,
        login: r.get(4)?,
    })
}

/// A comment of your review, not sent yet
#[derive(Serialize, Debug, PartialEq, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub id: i64,
    /// None, with `line`, for a draft that goes in the review's text
    pub path: Option<String>,
    /// A line of the pull request's version
    pub line: Option<u64>,
    pub body: String,
    /// The finding it was posted from
    pub finding: Option<String>,
    /// The same line in the base version, when it is unchanged there
    pub old_line: Option<u64>,
    /// The file's path in the base version, when it was renamed
    pub old_path: Option<String>,
    /// Which version `line` counts in: the pull request's, or the base's for a removed line
    pub side: Side,
    /// The first line of a range that ends at `line`
    pub start_line: Option<u64>,
    pub start_side: Option<Side>,
}

/// A side of the diff: the pull request's version, or the base's (removed lines)
#[derive(Serialize, serde::Deserialize, Debug, PartialEq, Clone, Copy, Default)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    #[default]
    New,
    Old,
}

impl Side {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Old => "old",
        }
    }

    fn parse(s: Option<String>) -> Option<Self> {
        match s.as_deref() {
            Some("old") => Some(Self::Old),
            Some("new") => Some(Self::New),
            _ => None,
        }
    }
}

fn draft_from(r: &rusqlite::Row) -> rusqlite::Result<Draft> {
    let n = |v: Option<i64>| v.and_then(|l| u64::try_from(l).ok());
    Ok(Draft {
        id: r.get(0)?,
        path: r.get(1)?,
        line: n(r.get(2)?),
        body: r.get(3)?,
        finding: r.get(4)?,
        old_line: n(r.get(5)?),
        old_path: r.get(6)?,
        side: Side::parse(r.get(7)?).unwrap_or_default(),
        start_line: n(r.get(8)?),
        start_side: Side::parse(r.get(9)?),
    })
}

/// A fix on a pull request: an agent changing its checkout, or its change waiting to be pushed or discarded
#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Fix {
    /// Sprocket's run; none when it never started
    pub run_id: Option<String>,
    /// The commit the checkout was at when it started: the change is read against it
    pub base_sha: String,
    /// What it fixes: `finding:12`, `thread:<id>`
    pub item: String,
    pub title: String,
    pub at: String,
    /// LeafDiff pushes the change itself once the agent is done
    pub push_when_done: bool,
    /// The pull request is yours: an automatic push then follows new commits on its branch
    pub mine: bool,
    /// Why the automatic push didn't happen: the change stays here, to push or discard by hand
    pub push_note: Option<String>,
    /// The commit the automatic push made
    pub pushed_sha: Option<String>,
}

/// A change to push now that its agent is done: its pull request, and how its run ended
#[derive(Debug, PartialEq)]
pub struct ToPush {
    pub pr_key: String,
    pub connector: String,
    pub repo: String,
    pub number: u64,
    pub state: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct RepoFolder {
    pub connector: String,
    pub repo: String,
    pub folder: String,
}

/// A pull request's key here: its host (with its port), its repository in lower case and its number
/// (`github.com/acme/shop#412`). By host rather than connector, so removing a connector and adding it again keeps the
/// questions and dismissals.
pub fn pr_key(connector: &Connector, repo: &str, number: u64) -> String {
    format!("{}/{}#{number}", connector.authority(), repo.to_ascii_lowercase())
}

/// What an item's key or a finding's id can be: short, one line.
fn valid_item(item: &str) -> Result<()> {
    if item.is_empty() || item.len() > 1000 || item.chars().any(char::is_control) {
        return Err(AppError::invalid("Invalid item"));
    }
    Ok(())
}

/// Forgets the question asked about an item (its answer is hidden; Sprocket keeps the question).
#[tauri::command]
pub fn item_question_forget(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64, item: String) -> Result<()> {
    let connector = crate::forge::connector_for(&db, &connector, &repo, number)?;
    valid_item(&item)?;
    db.forget_question(&pr_key(&connector, &repo, number), &item)
}

/// The files of the pull request you marked as viewed, with the mark of the diff you viewed. Kept here only: it
/// doesn't change the host's own Viewed boxes.
#[tauri::command]
pub fn viewed_files(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64) -> Result<HashMap<String, String>> {
    let connector = crate::forge::connector_for(&db, &connector, &repo, number)?;
    db.viewed(&pr_key(&connector, &repo, number))
}

#[tauri::command]
pub fn set_viewed(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64, path: String, mark: Option<String>) -> Result<()> {
    let connector = crate::forge::connector_for(&db, &connector, &repo, number)?;
    valid_item(&path)?;
    if mark.as_deref().is_some_and(|m| m.is_empty() || m.len() > 64 || !m.chars().all(|c| c.is_ascii_alphanumeric())) {
        return Err(AppError::invalid("Invalid mark"));
    }
    db.set_viewed(&pr_key(&connector, &repo, number), &path, mark.as_deref())
}

/// The question asked about each item of the pull request: `{item: questionId}`.
#[tauri::command]
pub fn item_questions(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64) -> Result<HashMap<String, String>> {
    let connector = crate::forge::connector_for(&db, &connector, &repo, number)?;
    db.questions(&pr_key(&connector, &repo, number))
}

/// The findings you dismissed on the pull request: `{findingId: reason}`.
#[tauri::command]
pub fn dismissed_findings(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64) -> Result<HashMap<String, Option<String>>> {
    let connector = crate::forge::connector_for(&db, &connector, &repo, number)?;
    db.dismissed(&pr_key(&connector, &repo, number))
}

#[tauri::command]
pub fn dismiss_finding(
    db: tauri::State<'_, Db>,
    connector: String,
    repo: String,
    number: u64,
    finding: String,
    reason: Option<String>,
    undo: bool,
) -> Result<()> {
    let connector = crate::forge::connector_for(&db, &connector, &repo, number)?;
    valid_item(&finding)?;
    let key = pr_key(&connector, &repo, number);
    if undo {
        db.undismiss(&key, &finding)
    } else {
        let reason = reason.as_deref().map(str::trim).filter(|r| !r.is_empty()).map(|r| r.chars().take(280).collect::<String>());
        db.dismiss(&key, &finding, reason.as_deref())
    }
}

#[tauri::command]
pub fn settings(db: tauri::State<'_, Db>) -> Result<HashMap<String, String>> {
    db.settings()
}

#[tauri::command]
pub fn set_setting(db: tauri::State<'_, Db>, key: String, value: Option<String>) -> Result<()> {
    db.set_setting(&key, value.as_deref().map(str::trim).filter(|v| !v.is_empty()))
}

pub(crate) fn check_item(item: &str) -> Result<()> {
    valid_item(item)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_one_fix_per_pull_request() {
        let db = Db::memory();
        let sha = "a".repeat(40);
        assert_eq!(db.fix("github.com/acme/shop#7").unwrap(), None);
        db.set_fix("github.com/acme/shop#7", None, &sha, "finding:12", "Pin the digest").unwrap();
        assert_eq!(db.fix("github.com/acme/shop#7").unwrap().unwrap().run_id, None);
        db.set_fix("github.com/acme/shop#7", Some("0f3a"), &sha, "finding:12", "Pin the digest").unwrap();
        let fix = db.fix("github.com/acme/shop#7").unwrap().unwrap();
        assert_eq!((fix.run_id.as_deref(), fix.base_sha.as_str(), fix.item.as_str(), fix.title.as_str()), (Some("0f3a"), sha.as_str(), "finding:12", "Pin the digest"));
        assert_eq!(db.fix("github.com/acme/shop#8").unwrap(), None);
        db.remove_fix("github.com/acme/shop#7").unwrap();
        assert_eq!(db.fix("github.com/acme/shop#7").unwrap(), None);
        db.set_setting("fixWorkflow", Some("fix-a-pull-request")).unwrap();
    }

    #[test]
    fn keeps_repositories_questions_dismissals_and_known_settings() {
        let db = Db::memory();
        let gh = Connector { id: "c1".into(), kind: Kind::Github, name: "GitHub".into(), web: "https://github.com".into(), login: "luc".into() };
        let lab = Connector { id: "c2".into(), kind: Kind::Gitlab, name: "Work".into(), web: "https://gitlab.acme.net".into(), login: "luc".into() };
        db.add_connector(&gh).unwrap();
        db.add_connector(&lab).unwrap();
        assert_eq!(db.connectors().unwrap(), vec![gh.clone(), lab.clone()]);
        assert_eq!(db.connector("c2").unwrap(), Some(lab));

        db.set_repo("c1", "Acme/Shop", "C:\\src\\shop").unwrap();
        assert_eq!(db.clone_of("c1", "acme/shop").unwrap().as_deref(), Some("C:\\src\\shop"));
        assert_eq!(db.clone_of("c2", "acme/shop").unwrap(), None);
        db.set_repo("c1", "acme/shop", "D:\\shop").unwrap();
        db.set_repo("c2", "team/infra/charts", "D:\\charts").unwrap();
        assert_eq!(db.repos().unwrap().len(), 2);

        let key = pr_key(&gh, "Acme/Shop", 412);
        assert_eq!(key, "github.com/acme/shop#412");
        db.set_question(&key, "finding:7", "abc").unwrap();
        db.set_question(&key, "finding:7", "def").unwrap();
        assert_eq!(db.questions(&key).unwrap()["finding:7"], "def");

        db.dismiss(&key, "7", Some("noise")).unwrap();
        assert_eq!(db.dismissed(&key).unwrap()["7"].as_deref(), Some("noise"));
        db.undismiss(&key, "7").unwrap();
        assert!(db.dismissed(&key).unwrap().is_empty());

        db.set_setting("reviewWorkflow", Some("review-a-pull-request")).unwrap();
        assert!(db.set_setting("token", Some("x")).is_err());
        assert_eq!(db.settings().unwrap()["reviewWorkflow"], "review-a-pull-request");

        let draft = |path: Option<&str>, line: Option<u64>, body: &str, finding: Option<&str>| Draft {
            path: path.map(str::to_string),
            line,
            body: body.into(),
            finding: finding.map(str::to_string),
            ..Draft::default()
        };
        let d = db.add_draft(&key, &draft(Some("a.rs"), Some(3), "Pin it", Some("7"))).unwrap();
        let general = db.add_draft(&key, &draft(None, None, "Overall fine", None)).unwrap();
        assert_eq!(db.draft_of_finding(&key, "7").unwrap().map(|x| x.id), Some(d));
        assert!(db.set_draft(&key, d, "Pin it, please").unwrap());
        assert!(!db.set_draft("github.com/other/x#1", d, "no").unwrap());
        let drafts = db.drafts(&key).unwrap();
        assert_eq!(drafts.len(), 2);
        assert_eq!(drafts.iter().find(|x| x.id == d).unwrap().body, "Pin it, please");
        db.remove_draft(&key, d).unwrap();
        assert_eq!(db.drafts(&key).unwrap().len(), 1);
        db.remove_drafts(&key, &[general]).unwrap();
        let ranged = Draft { path: Some("a.rs".into()), line: Some(9), side: Side::Old, start_line: Some(7), start_side: Some(Side::New), body: "x".into(), ..Draft::default() };
        let rid = db.add_draft(&key, &ranged).unwrap();
        let back = db.drafts(&key).unwrap().into_iter().find(|d| d.id == rid).unwrap();
        assert_eq!((back.side, back.start_line, back.start_side), (Side::Old, Some(7), Some(Side::New)));
        db.remove_drafts(&key, &[rid]).unwrap();

        db.set_viewed(&key, "a.rs", Some("k3f9")).unwrap();
        assert_eq!(db.viewed(&key).unwrap()["a.rs"], "k3f9");
        db.set_viewed(&key, "a.rs", None).unwrap();
        assert!(db.viewed(&key).unwrap().is_empty());
        db.forget_question(&key, "finding:7").unwrap();
        assert!(db.questions(&key).unwrap().is_empty());
        assert!(db.drafts(&key).unwrap().is_empty());

        db.remove_repo("c1", "ACME/shop").unwrap();
        assert_eq!(db.repos().unwrap().len(), 1);
        // A connector removed takes its clones with it
        db.remove_connector("c2").unwrap();
        assert!(db.repos().unwrap().is_empty());
        assert_eq!(db.connectors().unwrap(), vec![gh]);
    }
}
