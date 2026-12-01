//! What PR Reviewer keeps of its own, in SQLite in its data folder: which local clone holds each repository, a few
//! settings, the question asked about each item of a pull request, and the findings you dismissed. Findings and
//! questions themselves stay in Sprocket. Migrations are numbered by `user_version`, as in Sprocket.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::error::{AppError, Result};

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

    pub fn clone_of(&self, repo: &str) -> Result<Option<String>> {
        self.with(|c| c.query_row("SELECT folder FROM repos WHERE repo = ?1", [repo], |r| r.get(0)).optional())
    }

    pub fn repos(&self) -> Result<Vec<RepoFolder>> {
        self.with(|c| {
            let mut stmt = c.prepare("SELECT repo, folder FROM repos ORDER BY repo")?;
            stmt.query_map([], |r| Ok(RepoFolder { repo: r.get(0)?, folder: r.get(1)? }))?.collect()
        })
    }

    pub fn set_repo(&self, repo: &str, folder: &str) -> Result<()> {
        self.with(|c| c.execute("INSERT OR REPLACE INTO repos (repo, folder) VALUES (?1, ?2)", params![repo, folder]).map(drop))
    }

    pub fn remove_repo(&self, repo: &str) -> Result<()> {
        self.with(|c| c.execute("DELETE FROM repos WHERE repo = ?1", [repo]).map(drop))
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

#[derive(Serialize, Debug, PartialEq)]
pub struct RepoFolder {
    pub repo: String,
    pub folder: String,
}

/// A pull request's key, as Sprocket makes it: `owner/name#412`, in lower case.
pub fn pr_key(repo: &str, number: u64) -> String {
    format!("{}#{number}", repo.to_ascii_lowercase())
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
pub fn item_questions(db: tauri::State<'_, Db>, repo: String, number: u64) -> Result<HashMap<String, String>> {
    crate::github::check_pr(&repo, number)?;
    db.questions(&pr_key(&repo, number))
}

/// The findings you dismissed on the pull request: `{findingId: reason}`.
#[tauri::command]
pub fn dismissed_findings(db: tauri::State<'_, Db>, repo: String, number: u64) -> Result<HashMap<String, Option<String>>> {
    crate::github::check_pr(&repo, number)?;
    db.dismissed(&pr_key(&repo, number))
}

#[tauri::command]
pub fn dismiss_finding(
    db: tauri::State<'_, Db>,
    repo: String,
    number: u64,
    finding: String,
    reason: Option<String>,
    undo: bool,
) -> Result<()> {
    crate::github::check_pr(&repo, number)?;
    valid_item(&finding)?;
    let key = pr_key(&repo, number);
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
        db.set_repo("Acme/Shop", "C:\\src\\shop").unwrap();
        assert_eq!(db.clone_of("acme/shop").unwrap().as_deref(), Some("C:\\src\\shop"));
        db.set_repo("acme/shop", "D:\\shop").unwrap();
        assert_eq!(db.repos().unwrap().len(), 1);

        let key = pr_key("Acme/Shop", 412);
        assert_eq!(key, "acme/shop#412");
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

        db.remove_repo("ACME/shop").unwrap();
        assert!(db.repos().unwrap().is_empty());
    }
}
