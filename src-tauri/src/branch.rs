//! Updating a pull request from its target branch: how many of the target's commits it lacks, and bringing them in.
//! The host does the update (a merge commit or a rebase of the branch), never a checkout here, and only while the
//! branch is still at the commit you saw: a click can't update it twice, nor over someone's new commits.
//!
//! - GitHub: a merge (REST `update-branch`) or a rebase (GraphQL `updatePullRequestBranch`, which an older GitHub
//!   Enterprise server may not offer).
//! - GitLab: a rebase only; its API has no update by merge.

use std::time::Duration;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::checkout::{check_branch, check_sha};
use crate::db::{Db, pr_key};
use crate::error::{AppError, Result};
use crate::fix::Working;
use crate::forge::{Api, Cache, Kind, connector_for, token_of};

/// How long an update is waited for, once the host has taken it: past this, it says the host is still at it
const WAIT_TRIES: u32 = 12;
const WAIT_STEP: Duration = Duration::from_millis(1500);

fn error(message: impl Into<String>) -> AppError {
    AppError::new("forge", message)
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum UpdateMethod {
    Merge,
    Rebase,
}

/// Where the pull request stands against its target branch
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Behind {
    /// The target's commits the pull request doesn't have
    pub behind: u64,
    /// Whether it conflicts with the target; none while the host is still working it out
    pub conflicts: Option<bool>,
    /// The head commit this is about: an update goes only while the branch is still there
    pub head_sha: String,
    pub base_ref: String,
    /// How its host can update it
    pub methods: Vec<UpdateMethod>,
}

/// What an update came to: the branch's new head, or none when the host is still at it
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Updated {
    pub head_sha: Option<String>,
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

/// From GitHub's pull request (REST) and its comparison with the target
fn github_behind(pr: &Value, compare: &Value) -> Behind {
    Behind {
        behind: compare["behind_by"].as_u64().unwrap_or_default(),
        // `mergeable` is null while GitHub works it out; `dirty` is its word for conflicts
        conflicts: if pr["mergeable"].is_null() { None } else { Some(pr["mergeable_state"] == "dirty" || pr["mergeable"] == false) },
        head_sha: text(&pr["head"]["sha"]),
        base_ref: text(&pr["base"]["ref"]),
        methods: vec![UpdateMethod::Merge, UpdateMethod::Rebase],
    }
}

/// From GitLab's merge request, asked with `include_diverged_commits_count`
fn gitlab_behind(mr: &Value) -> Behind {
    Behind {
        behind: mr["diverged_commits_count"].as_u64().unwrap_or_default(),
        conflicts: mr["has_conflicts"].as_bool(),
        head_sha: text(&mr["sha"]),
        base_ref: text(&mr["target_branch"]),
        methods: vec![UpdateMethod::Rebase],
    }
}

fn gitlab_path(repo: &str, number: u64) -> String {
    format!("/projects/{}/merge_requests/{number}", repo.replace('/', "%2F"))
}

async fn behind_of(api: &Api<'_>, repo: &str, number: u64) -> Result<Behind> {
    match api.connector.kind {
        Kind::Github => {
            let pr = api.get_fresh(&format!("/repos/{repo}/pulls/{number}")).await?.body;
            let (base, head) = (text(&pr["base"]["ref"]), text(&pr["head"]["sha"]));
            check_branch(&base)?;
            check_sha(&head)?;
            // Compared by commit: the head may be on a fork, whose commits the repository has under the pull request
            let compare = api.get(&format!("/repos/{repo}/compare/{base}...{head}")).await?.body;
            Ok(github_behind(&pr, &compare))
        }
        Kind::Gitlab => {
            let mr = api.get_fresh(&format!("{}?include_diverged_commits_count=true", gitlab_path(repo, number))).await?.body;
            Ok(gitlab_behind(&mr))
        }
    }
}

async fn pause() {
    // No timer of its own here: a blocking sleep on a thread of the pool
    let _ = tauri::async_runtime::spawn_blocking(|| std::thread::sleep(WAIT_STEP)).await;
}

/// Waits a while for the head to leave `from`: the host takes the update at once and does it after
async fn moved_head(api: &Api<'_>, repo: &str, number: u64, from: &str) -> Result<Option<String>> {
    for _ in 0..WAIT_TRIES {
        pause().await;
        let head = match api.connector.kind {
            Kind::Github => text(&api.get_fresh(&format!("/repos/{repo}/pulls/{number}")).await?.body["head"]["sha"]),
            Kind::Gitlab => {
                let mr = api.get_fresh(&format!("{}?include_rebase_in_progress=true", gitlab_path(repo, number))).await?.body;
                if mr["rebase_in_progress"] == true {
                    continue;
                }
                let head = text(&mr["sha"]);
                // Its last error counts only when the head didn't move: it may be an older one
                if head.eq_ignore_ascii_case(from)
                    && let Some(why) = mr["merge_error"].as_str().filter(|s| !s.is_empty())
                {
                    return Err(error(format!("GitLab couldn't rebase it: {why}")));
                }
                head
            }
        };
        if !head.is_empty() && !head.eq_ignore_ascii_case(from) {
            return Ok(Some(head));
        }
    }
    Ok(None)
}

/// A rebase by GitHub's GraphQL API, which needs the pull request's node id
async fn github_rebase(api: &Api<'_>, repo: &str, number: u64, head_sha: &str) -> Result<()> {
    let pr = api.get_fresh(&format!("/repos/{repo}/pulls/{number}")).await?.body;
    let query = "mutation($id: ID!, $sha: GitObjectID!) { updatePullRequestBranch(input: { pullRequestId: $id, expectedHeadOid: $sha, updateMethod: REBASE }) { pullRequest { headRefOid } } }";
    let (data, errors) = crate::github::graphql(api, query, json!({ "id": text(&pr["node_id"]), "sha": head_sha })).await?;
    if !data["updatePullRequestBranch"]["pullRequest"].is_null() {
        return Ok(());
    }
    // An older GitHub Enterprise server knows the mutation without its `updateMethod`, or not at all
    if errors.iter().any(|e| e.contains("updateMethod") || (e.contains("updatePullRequestBranch") && e.contains("exist"))) {
        return Err(error("This GitHub server can't rebase a pull request from LeafDiff: update it with a merge instead"));
    }
    Err(error(if errors.is_empty() { "GitHub didn't update the branch".to_string() } else { format!("GitHub: {}", errors.join("; ")) }))
}

/// How far behind its target branch the pull request is, and whether it conflicts with it.
#[tauri::command]
pub async fn pr_behind(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    connector: String,
    repo: String,
    number: u64,
) -> Result<Behind> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    behind_of(&api, &repo, number).await
}

/// Brings the target branch's commits into the pull request, by `method`, only while its head is `head_sha`. Waits a
/// little for the host to have done it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pr_update_branch(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    working: tauri::State<'_, Working>,
    connector: String,
    repo: String,
    number: u64,
    method: UpdateMethod,
    head_sha: String,
) -> Result<Updated> {
    check_sha(&head_sha)?;
    let connector = connector_for(&db, &connector, &repo, number)?;
    let key = pr_key(&connector, &repo, number);
    let _one_at_a_time = working.claim(&key)?;
    // A fix waiting in the checkout was made on this head: pushing it after the update would be refused
    if db.fix(&key)?.is_some_and(|f| f.pushed_sha.is_none()) {
        return Err(AppError::new("fixPending", "A fix is going or waiting on this pull request: push or discard it first"));
    }
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    match (connector.kind, method) {
        (Kind::Github, UpdateMethod::Merge) => {
            let url = format!("{}/repos/{repo}/pulls/{number}/update-branch", connector.api());
            api.send(Method::PUT, &url, Some(&json!({ "expected_head_sha": head_sha }))).await?;
        }
        (Kind::Github, UpdateMethod::Rebase) => github_rebase(&api, &repo, number, &head_sha).await?,
        (Kind::Gitlab, UpdateMethod::Merge) => return Err(AppError::invalid("GitLab updates a merge request by rebase only")),
        (Kind::Gitlab, UpdateMethod::Rebase) => {
            // GitLab's rebase takes no expected commit: the head is checked just before
            let mr = api.get_fresh(&gitlab_path(&repo, number)).await?.body;
            if !text(&mr["sha"]).eq_ignore_ascii_case(&head_sha) {
                return Err(AppError::new("moved", "The merge request has changed on GitLab: refresh it"));
            }
            let url = format!("{}{}/rebase", connector.api(), gitlab_path(&repo, number));
            api.send(Method::PUT, &url, None).await?;
        }
    }
    Ok(Updated { head_sha: moved_head(&api, &repo, number, &head_sha).await? })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_how_far_behind_a_github_pull_request_is() {
        let pr = json!({ "head": { "sha": "a".repeat(40) }, "base": { "ref": "main" }, "mergeable": true, "mergeable_state": "behind" });
        let compare = json!({ "behind_by": 3, "ahead_by": 2 });
        assert_eq!(
            github_behind(&pr, &compare),
            Behind { behind: 3, conflicts: Some(false), head_sha: "a".repeat(40), base_ref: "main".into(), methods: vec![UpdateMethod::Merge, UpdateMethod::Rebase] }
        );
        let dirty = json!({ "head": { "sha": "b" }, "base": { "ref": "main" }, "mergeable": false, "mergeable_state": "dirty" });
        assert_eq!(github_behind(&dirty, &json!({ "behind_by": 1 })).conflicts, Some(true));
        let working = json!({ "head": { "sha": "b" }, "base": { "ref": "main" }, "mergeable": null, "mergeable_state": "unknown" });
        assert_eq!(github_behind(&working, &json!({})).conflicts, None);
    }

    #[test]
    fn reads_how_far_behind_a_gitlab_merge_request_is() {
        let mr = json!({ "sha": "c", "target_branch": "develop", "diverged_commits_count": 5, "has_conflicts": false });
        assert_eq!(gitlab_behind(&mr), Behind { behind: 5, conflicts: Some(false), head_sha: "c".into(), base_ref: "develop".into(), methods: vec![UpdateMethod::Rebase] });
        assert_eq!(gitlab_path("group/sub/app", 7), "/projects/group%2Fsub%2Fapp/merge_requests/7");
    }

    #[test]
    fn takes_the_update_method_by_name() {
        assert_eq!(serde_json::from_str::<UpdateMethod>("\"rebase\"").unwrap(), UpdateMethod::Rebase);
        assert!(serde_json::from_str::<UpdateMethod>("\"squash\"").is_err());
    }
}
