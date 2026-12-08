//! Local statuses: where each pull request stands for you, from what LeafDiff knows here (your drafts, the review you
//! last published and at which commit, the Sprocket runs it started) and kept on this computer: the host is never
//! told. The status itself is worked out by the interface (`localStatus.ts`) from these facts and the list's CI.
//!
//! The runs are LeafDiff's own record of what it started, with their state as last seen: Sprocket's list keeps the
//! latest hundred runs, so one that ended long ago would otherwise be forgotten.

use std::collections::HashMap;

use reqwest::Method;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::{Db, pr_key};
use crate::error::{AppError, Result};
use crate::forge::check_pr;
use crate::sprocket::{self, SprocketHttp};

/// What a status set by hand can be: the interface's names
const STATUSES: &[&str] = &["waiting", "running", "decision", "publish", "done", "blocked"];
/// The most pull requests asked about at once
const MAX_ASKED: usize = 1000;

/// A review LeafDiff started, as last seen
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRun {
    /// Sprocket's word (`passed`, `failed`…), `ended` when it left Sprocket's list unseen, none before it was seen
    pub state: Option<String>,
    pub findings: u64,
    /// Findings of the pull request you dismissed since it started
    pub dismissed: u64,
}

/// What LeafDiff knows of a pull request here
#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    /// Comments of your review not published
    pub drafts: u64,
    /// The status you set by hand
    pub manual: Option<String>,
    /// The head commit at which you last published a review from LeafDiff
    pub published_head: Option<String>,
    /// A run LeafDiff started that is going: `running`, or `waiting` (on you)
    pub active: Option<String>,
    /// The latest review LeafDiff started since you last published, or ever if you never did
    pub review: Option<ReviewRun>,
}

impl Db {
    fn add_run(&self, pr_key: &str, run_id: &str, kind: &str) -> Result<()> {
        self.with(|c| c.execute("INSERT OR IGNORE INTO runs (run_id, pr_key, kind) VALUES (?1, ?2, ?3)", params![run_id, pr_key, kind]).map(drop))
    }

    /// The runs not known to have ended
    fn going_runs(&self) -> Result<Vec<String>> {
        self.with(|c| {
            let mut stmt = c.prepare("SELECT run_id FROM runs WHERE state IS NULL OR state IN ('running', 'waiting')")?;
            stmt.query_map([], |r| r.get(0))?.collect()
        })
    }

    fn set_run(&self, run_id: &str, state: &str, findings: Option<u64>) -> Result<bool> {
        self.with(|c| {
            c.execute(
                "UPDATE runs SET state = ?2, finding_count = COALESCE(?3, finding_count)
                 WHERE run_id = ?1 AND (state IS NOT ?2 OR finding_count IS NOT COALESCE(?3, finding_count))",
                params![run_id, state, findings.map(|n| n as i64)],
            )
            .map(|n| n > 0)
        })
    }

    /// A review published at `head`: the status you set by hand goes, as it is done
    fn set_published(&self, pr_key: &str, head: &str) -> Result<()> {
        self.with(|c| {
            c.execute(
                "INSERT INTO statuses (pr_key, manual, published_head, published_at) VALUES (?1, NULL, ?2, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                 ON CONFLICT (pr_key) DO UPDATE SET manual = NULL, published_head = ?2, published_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')",
                params![pr_key, head],
            )
            .map(drop)
        })
    }

    fn set_manual(&self, pr_key: &str, status: Option<&str>) -> Result<()> {
        self.with(|c| {
            c.execute("INSERT INTO statuses (pr_key, manual) VALUES (?1, ?2) ON CONFLICT (pr_key) DO UPDATE SET manual = ?2", params![pr_key, status]).map(drop)
        })
    }

    fn facts(&self, pr_key: &str) -> Result<Facts> {
        self.with(|c| {
            let drafts: i64 = c.query_row("SELECT COUNT(*) FROM drafts WHERE pr_key = ?1", [pr_key], |r| r.get(0))?;
            let (manual, published_head, published_at): (Option<String>, Option<String>, Option<String>) = c
                .query_row("SELECT manual, published_head, published_at FROM statuses WHERE pr_key = ?1", [pr_key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()?
                .unwrap_or_default();
            // Waiting on you first: a run asking something counts before one at work
            let active: Option<String> = c
                .query_row(
                    "SELECT COALESCE(state, 'running') FROM runs WHERE pr_key = ?1 AND (state IS NULL OR state IN ('running', 'waiting'))
                     ORDER BY state = 'waiting' DESC LIMIT 1",
                    [pr_key],
                    |r| r.get(0),
                )
                .optional()?;
            let review = c
                .query_row(
                    "SELECT state, COALESCE(finding_count, 0), started_at FROM runs
                     WHERE pr_key = ?1 AND kind = 'review' AND (?2 IS NULL OR started_at >= ?2)
                     ORDER BY started_at DESC, rowid DESC LIMIT 1",
                    params![pr_key, published_at],
                    |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?)),
                )
                .optional()?;
            let review = match review {
                Some((state, findings, started_at)) => {
                    let dismissed: i64 = c.query_row("SELECT COUNT(*) FROM dismissed WHERE pr_key = ?1 AND at >= ?2", params![pr_key, started_at], |r| r.get(0))?;
                    Some(ReviewRun { state, findings: findings.max(0) as u64, dismissed: dismissed.max(0) as u64 })
                }
                None => None,
            };
            Ok(Facts { drafts: drafts.max(0) as u64, manual, published_head, active, review })
        })
    }
}

/// A run LeafDiff just started on the pull request. Not kept is logged, not failed: the run started.
pub(crate) fn started(db: &Db, pr_key: &str, run: &Value, kind: &str) {
    if let Some(id) = run["id"].as_str()
        && let Err(e) = db.add_run(pr_key, id, kind)
    {
        log::warn!("A run started, but LeafDiff didn't keep it: {}", e.message);
    }
}

/// A review published whole at `head`. Not kept is logged, not failed: the review went.
pub(crate) fn published(db: &Db, pr_key: &str, head: &str) {
    if let Err(e) = db.set_published(pr_key, head) {
        log::warn!("A review was published, but LeafDiff didn't note it: {}", e.message);
    }
}

#[derive(Deserialize)]
pub struct Listed {
    connector: String,
    repo: String,
    number: u64,
}

/// What LeafDiff knows of each pull request listed, by `connector/repo#number`, as the interface keys them. One whose
/// connector is gone isn't in the answer.
#[tauri::command]
pub fn local_statuses(db: tauri::State<'_, Db>, prs: Vec<Listed>) -> Result<HashMap<String, Facts>> {
    let connectors: HashMap<String, crate::forge::Connector> = db.connectors()?.into_iter().map(|c| (c.id.clone(), c)).collect();
    let mut out = HashMap::new();
    for pr in prs.iter().take(MAX_ASKED) {
        let Some(connector) = connectors.get(&pr.connector) else { continue };
        if check_pr(connector.kind, &pr.repo, pr.number).is_err() {
            continue;
        }
        let facts = db.facts(&pr_key(connector, &pr.repo, pr.number))?;
        out.insert(format!("{}/{}#{}", pr.connector, pr.repo, pr.number), facts);
    }
    Ok(out)
}

/// Sets the pull request's status by hand, or back to automatic (none).
#[tauri::command]
pub fn set_local_status(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64, status: Option<String>) -> Result<()> {
    let connector = crate::forge::connector_for(&db, &connector, &repo, number)?;
    if status.as_deref().is_some_and(|s| !STATUSES.contains(&s)) {
        return Err(AppError::invalid("Unknown status"));
    }
    db.set_manual(&pr_key(&connector, &repo, number), status.as_deref())
}

/// The state Sprocket gives each run of its list, by id, with its findings
fn states_of(list: &Value) -> HashMap<String, (String, Option<u64>)> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|run| Some((run["id"].as_str()?.to_string(), (run["state"].as_str()?.to_string(), run["findingCount"].as_u64()))))
        .collect()
}

/// Asks Sprocket how the runs LeafDiff started and hasn't seen end are doing, and keeps it. Its list holds every run
/// still going, so one missing from it has ended. Whether anything changed.
/// Then pushes the changes asked to be pushed when their agent is done, now that it is.
#[tauri::command]
pub async fn runs_refresh(
    http: tauri::State<'_, SprocketHttp>,
    forge_http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, crate::forge::Cache>,
    db: tauri::State<'_, Db>,
    working: tauri::State<'_, crate::fix::Working>,
) -> Result<bool> {
    let going = db.going_runs()?;
    if going.is_empty() {
        return crate::fix::push_ended(&forge_http, &cache, &db, &working).await;
    }
    let list = sprocket::send(&http, &sprocket::connection()?, Method::GET, "/v1/runs", None).await?;
    if !list.is_array() {
        return Err(AppError::new("sprocket", "Sprocket's list of runs can't be read"));
    }
    let states = states_of(&list);
    let mut changed = false;
    for id in going {
        changed |= match states.get(&id) {
            Some((state, findings)) => db.set_run(&id, state, *findings)?,
            None => db.set_run(&id, "ended", None)?,
        };
    }
    changed |= crate::fix::push_ended(&forge_http, &cache, &db, &working).await?;
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PR: &str = "github.com/acme/shop#1";

    fn at(db: &Db, sql: &str) {
        db.with(|c| c.execute_batch(sql)).unwrap();
    }

    #[test]
    fn finds_the_changes_to_push_once_their_agent_is_done() {
        use crate::db::ToPush;
        let db = Db::memory();
        let sha = "a".repeat(40);
        db.set_fix(PR, Some("r9"), &sha, "change", "Pin the digest").unwrap();
        db.add_run(PR, "r9", "fix").unwrap();
        // Not asked to push by itself
        db.set_run("r9", "passed", None).unwrap();
        assert!(db.fixes_to_push().unwrap().is_empty());
        db.set_fix_push(PR, Some(("c1", "acme/shop", 1, true))).unwrap();
        let fix = db.fix(PR).unwrap().unwrap();
        assert!(fix.push_when_done && fix.mine && fix.push_note.is_none());
        assert_eq!(
            db.fixes_to_push().unwrap(),
            vec![ToPush { pr_key: PR.into(), connector: "c1".into(), repo: "acme/shop".into(), number: 1, state: "passed".into() }]
        );
        // Once tried, not again: pushed, or kept with why it wasn't
        db.set_fix_pushed(PR, Some("The agent changed nothing"), None).unwrap();
        assert!(db.fixes_to_push().unwrap().is_empty());
        assert_eq!(db.fix(PR).unwrap().unwrap().push_note.as_deref(), Some("The agent changed nothing"));
        // Another change on it starts clean, and waits for its own run
        db.set_fix(PR, Some("r10"), &sha, "change", "Again").unwrap();
        db.set_fix_push(PR, Some(("c1", "acme/shop", 1, true))).unwrap();
        db.add_run(PR, "r10", "fix").unwrap();
        assert!(db.fixes_to_push().unwrap().is_empty());
        db.set_run("r10", "failed", None).unwrap();
        assert_eq!(db.fixes_to_push().unwrap()[0].state, "failed");
    }

    #[test]
    fn knows_nothing_of_a_pull_request_it_never_saw() {
        assert_eq!(Db::memory().facts(PR).unwrap(), Facts::default());
    }

    #[test]
    fn follows_a_review_from_its_start_to_its_findings() {
        let db = Db::memory();
        db.add_run(PR, "r1", "review").unwrap();
        // Not seen yet: going
        assert_eq!(db.facts(PR).unwrap().active.as_deref(), Some("running"));
        assert_eq!(db.going_runs().unwrap(), vec!["r1".to_string()]);
        assert!(db.set_run("r1", "waiting", None).unwrap());
        assert_eq!(db.facts(PR).unwrap().active.as_deref(), Some("waiting"));
        // The same again changes nothing
        assert!(!db.set_run("r1", "waiting", None).unwrap());
        db.set_run("r1", "passed", Some(3)).unwrap();
        let facts = db.facts(PR).unwrap();
        assert_eq!((facts.active, facts.review), (None, Some(ReviewRun { state: Some("passed".into()), findings: 3, dismissed: 0 })));
        assert!(db.going_runs().unwrap().is_empty());
        // A fix going counts as a run at work, not as a review
        db.add_run(PR, "f1", "fix").unwrap();
        let facts = db.facts(PR).unwrap();
        assert_eq!((facts.active.as_deref(), facts.review.map(|r| r.findings)), (Some("running"), Some(3)));
    }

    #[test]
    fn counts_the_findings_dismissed_since_the_review_started() {
        let db = Db::memory();
        at(&db, "INSERT INTO runs (run_id, pr_key, kind, state, finding_count, started_at) VALUES ('r1', 'github.com/acme/shop#1', 'review', 'passed', 2, '2026-12-08T10:00:00Z')");
        at(&db, "INSERT INTO dismissed (pr_key, finding, at) VALUES ('github.com/acme/shop#1', 'old', '2026-12-07T10:00:00Z'), ('github.com/acme/shop#1', 'new', '2026-12-08T11:00:00Z')");
        assert_eq!(db.facts(PR).unwrap().review.unwrap().dismissed, 1);
    }

    #[test]
    fn a_publish_ends_the_reviews_before_it_and_the_status_set_by_hand() {
        let db = Db::memory();
        at(&db, "INSERT INTO runs (run_id, pr_key, kind, state, finding_count, started_at) VALUES ('r1', 'github.com/acme/shop#1', 'review', 'passed', 2, '2026-01-01T10:00:00Z')");
        db.set_manual(PR, Some("blocked")).unwrap();
        assert_eq!(db.facts(PR).unwrap().manual.as_deref(), Some("blocked"));
        db.set_published(PR, "abc").unwrap();
        let facts = db.facts(PR).unwrap();
        assert_eq!((facts.manual, facts.published_head.as_deref(), facts.review), (None, Some("abc"), None));
        // A review started since counts again
        db.add_run(PR, "r2", "review").unwrap();
        assert!(db.facts(PR).unwrap().review.is_some());
        db.set_manual(PR, None).unwrap();
        assert_eq!(db.facts(PR).unwrap().published_head.as_deref(), Some("abc"));
    }

    #[test]
    fn reads_sprockets_list_of_runs() {
        let list = json!([{ "id": "r1", "state": "passed", "findingCount": 2 }, { "id": "r2", "state": "running" }, { "state": "x" }]);
        let states = states_of(&list);
        assert_eq!(states.len(), 2);
        assert_eq!(states["r1"], ("passed".to_string(), Some(2)));
        assert_eq!(states["r2"], ("running".to_string(), None));
    }
}
