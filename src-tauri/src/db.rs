//! What Difflet keeps of its own, in SQLite in its data folder: which local clone holds each repository, a few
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
];

/// The settings the interface may read and write
const SETTINGS: &[&str] = &["reviewWorkflow", "explainAgent"];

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

    fn with<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T> {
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
                c.prepare("SELECT id, path, line, body, finding, old_line, old_path FROM drafts WHERE pr_key = ?1 ORDER BY path, line, id")?;
            stmt.query_map([pr_key], draft_from)?.collect()
        })
    }

    /// The draft already made from a finding, so posting it twice makes one
    pub fn draft_of_finding(&self, pr_key: &str, finding: &str) -> Result<Option<Draft>> {
        self.with(|c| {
            c.query_row(
                "SELECT id, path, line, body, finding, old_line, old_path FROM drafts WHERE pr_key = ?1 AND finding = ?2",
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
                "INSERT INTO drafts (pr_key, path, line, body, finding, old_line, old_path) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![pr_key, d.path, n(d.line), d.body, d.finding, n(d.old_line), d.old_path],
            )?;
            Ok(c.last_insert_rowid())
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
    })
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
        assert!(db.drafts(&key).unwrap().is_empty());

        db.remove_repo("c1", "ACME/shop").unwrap();
        assert_eq!(db.repos().unwrap().len(), 1);
        // A connector removed takes its clones with it
        db.remove_connector("c2").unwrap();
        assert!(db.repos().unwrap().is_empty());
        assert_eq!(db.connectors().unwrap(), vec![gh]);
    }
}
