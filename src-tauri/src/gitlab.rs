//! GitLab, on gitlab.com or self-hosted: how Difflet reads merge requests there (REST API v4).
//!
//! A merge request is shown as a pull request: its `iid` is the number, its project's full path (`group/sub/project`)
//! the repository, its diff notes the review threads, its head pipeline the checks.

use reqwest::Method;
use serde_json::{Value, json};

use crate::error::{AppError, Result};
use crate::forge::{Api, Kind, PrDetail, PrFile, PrSummary, Reviewer, Thread, ThreadComment, User, check_repo, count_lines};
use crate::db::Side;
use crate::review::LineComment;

/// Pages of 100 read at most, for diffs and discussions
const MAX_PAGES: usize = 30;

fn error(message: impl Into<String>) -> AppError {
    AppError::new("forge", message)
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

/// `group/sub/project` → `group%2Fsub%2Fproject`, as GitLab takes a project in a path (the path was checked: only
/// letters, digits, `-_.` and slashes)
fn project(repo: &str) -> String {
    repo.replace('/', "%2F")
}

pub async fn user(api: &Api<'_>) -> Result<User> {
    let v = api.get("/user").await?.body;
    Ok(User {
        login: v["username"].as_str().ok_or_else(|| error("GitLab didn't say who the token belongs to"))?.to_string(),
        name: v["name"].as_str().map(str::to_string),
    })
}

fn state_of(state: &str) -> &'static str {
    match state {
        "opened" => "open",
        "merged" => "merged",
        _ => "closed",
    }
}

/// `group/sub/project!12` → `group/sub/project`
fn repo_of(mr: &Value) -> Option<String> {
    let full = mr["references"]["full"].as_str()?;
    let (repo, _) = full.rsplit_once('!')?;
    check_repo(Kind::Gitlab, repo).ok()?;
    Some(repo.to_string())
}

fn summaries(connector: &str, list: &Value) -> Vec<PrSummary> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|mr| {
            Some(PrSummary {
                connector: connector.to_string(),
                repo: repo_of(mr)?,
                number: mr["iid"].as_u64()?,
                title: mr["title"].as_str()?.to_string(),
                author: mr["author"]["username"].as_str().map(str::to_string),
                updated_at: text(&mr["updated_at"]),
                draft: mr["draft"].as_bool().unwrap_or(false),
                state: state_of(mr["state"].as_str().unwrap_or("opened")).to_string(),
                url: mr["web_url"].as_str()?.to_string(),
                comments: mr["user_notes_count"].as_u64().unwrap_or(0),
            })
        })
        .collect()
}

/// The query behind each tab: merge requests you review, your own, and the ones you reviewed that are merged
fn tab_query(tab: &str, login: &str) -> Result<String> {
    let base = "order_by=updated_at&sort=desc&per_page=50";
    // A username is letters, digits, `-_.`: safe in a query
    if login.is_empty() || !login.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) {
        return Err(error("The connector's username is unusual: add it again"));
    }
    Ok(match tab {
        "review" => format!("/merge_requests?scope=all&state=opened&reviewer_username={login}&{base}"),
        "mine" => format!("/merge_requests?scope=created_by_me&state=opened&{base}"),
        "done" => format!("/merge_requests?scope=all&state=merged&reviewer_username={login}&{base}"),
        _ => return Err(AppError::invalid("Unknown list")),
    })
}

pub async fn list(api: &Api<'_>, tab: &str) -> Result<Vec<PrSummary>> {
    let path = tab_query(tab, &api.connector.login)?;
    Ok(summaries(&api.connector.id, &api.get(&path).await?.body))
}

/// Every page of a list, while GitLab says there is a next one
async fn all_pages(api: &Api<'_>, path: &str) -> Result<Vec<Value>> {
    let mut items = Vec::new();
    let mut page = 1;
    for _ in 0..MAX_PAGES {
        let answer = api.get(&format!("{path}{}per_page=100&page={page}", if path.contains('?') { "&" } else { "?" })).await?;
        items.extend(answer.body.as_array().cloned().unwrap_or_default());
        let next = answer.headers.get("x-next-page").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<usize>().ok());
        match next {
            Some(n) if n > page => page = n,
            _ => break,
        }
    }
    Ok(items)
}

/// The head pipeline's status as GitHub's checks are told: passing, failing or still going
fn checks_of(status: Option<&str>) -> Option<String> {
    Some(
        match status? {
            "success" => "SUCCESS",
            "failed" => "FAILURE",
            "canceled" | "canceling" => "ERROR",
            "created" | "waiting_for_resource" | "preparing" | "waiting_for_callback" | "pending" | "running" | "scheduled" => "PENDING",
            "manual" => "EXPECTED",
            _ => return None,
        }
        .to_string(),
    )
}

/// Diff notes, grouped as GitLab groups them; system notes and plain comments (not on a line) left out
fn threads_of(discussions: &[Value], head_sha: &str) -> Vec<Thread> {
    discussions
        .iter()
        .filter_map(|d| {
            let notes: Vec<&Value> = d["notes"].as_array()?.iter().filter(|n| !n["system"].as_bool().unwrap_or(false)).collect();
            let first = notes.first()?;
            let position = &first["position"];
            let path = position["new_path"].as_str().or(position["old_path"].as_str())?.to_string();
            let resolvable: Vec<&&Value> = notes.iter().filter(|n| n["resolvable"].as_bool().unwrap_or(false)).collect();
            // On a removed line GitLab gives the old number alone
            let (line, side) = match (position["new_line"].as_u64(), position["old_line"].as_u64()) {
                (Some(new), _) => (Some(new), Side::New),
                (None, Some(old)) => (Some(old), Side::Old),
                (None, None) => (None, Side::New),
            };
            Some(Thread {
                id: text(&d["id"]),
                path,
                line,
                side,
                start_line: position["line_range"]["start"]["new_line"].as_u64().filter(|start| Some(*start) != line),
                resolved: !resolvable.is_empty() && resolvable.iter().all(|n| n["resolved"].as_bool().unwrap_or(false)),
                // Left on an older version of the merge request: GitLab keeps the line it was on then
                outdated: position["head_sha"].as_str().is_some_and(|sha| !sha.eq_ignore_ascii_case(head_sha)),
                diff_hunk: None,
                comments: notes
                    .iter()
                    .map(|n| ThreadComment {
                        id: n["id"].to_string(),
                        author: n["author"]["username"].as_str().map(str::to_string),
                        body: text(&n["body"]),
                        created_at: text(&n["created_at"]),
                        url: String::new(),
                    })
                    .collect(),
            })
        })
        .collect()
}

fn detail_from(connector: &str, repo: &str, mr: &Value, discussions: &[Value], approved_by: &[String], warnings: Vec<String>) -> Result<PrDetail> {
    let web_url = text(&mr["web_url"]);
    let head_sha = mr["sha"].as_str().or(mr["diff_refs"]["head_sha"].as_str()).ok_or_else(|| error("GitLab didn't give the merge request's head commit yet: refresh in a moment"))?;
    let mut threads = threads_of(discussions, head_sha);
    for t in &mut threads {
        for c in &mut t.comments {
            c.url = format!("{web_url}#note_{}", c.id);
        }
    }
    let mut reviewers: Vec<Reviewer> = approved_by.iter().map(|name| Reviewer { name: name.clone(), state: "APPROVED".into() }).collect();
    for r in mr["reviewers"].as_array().into_iter().flatten() {
        if let Some(name) = r["username"].as_str()
            && !reviewers.iter().any(|x| x.name == name)
        {
            reviewers.push(Reviewer { name: name.to_string(), state: "REQUESTED".into() });
        }
    }
    Ok(PrDetail {
        connector: connector.to_string(),
        repo: repo.to_string(),
        number: mr["iid"].as_u64().unwrap_or_default(),
        title: text(&mr["title"]),
        body: text(&mr["description"]),
        url: web_url,
        state: match mr["state"].as_str() {
            Some("opened") => "OPEN",
            Some("merged") => "MERGED",
            _ => "CLOSED",
        }
        .into(),
        draft: mr["draft"].as_bool().unwrap_or(false),
        author: mr["author"]["username"].as_str().map(str::to_string),
        head_ref: text(&mr["source_branch"]),
        head_sha: head_sha.to_string(),
        base_ref: text(&mr["target_branch"]),
        cross_repository: mr["source_project_id"] != mr["target_project_id"],
        // Counted from the files instead: GitLab doesn't give them here
        additions: 0,
        deletions: 0,
        changed_files: mr["changes_count"].as_str().and_then(|c| c.trim_end_matches('+').parse().ok()).unwrap_or_default(),
        created_at: text(&mr["created_at"]),
        updated_at: text(&mr["updated_at"]),
        review_decision: None,
        reviewers,
        checks: checks_of(mr["head_pipeline"]["status"].as_str()),
        threads,
        warnings,
    })
}

pub async fn detail(api: &Api<'_>, repo: &str, number: u64) -> Result<PrDetail> {
    let base = format!("/projects/{}/merge_requests/{number}", project(repo));
    let mr = api.get(&base).await?.body;
    let mut warnings = Vec::new();
    let discussions = match all_pages(api, &format!("{base}/discussions")).await {
        Ok(d) => d,
        Err(e) => {
            warnings.push(format!("Threads: {}", e.message));
            Vec::new()
        }
    };
    // Approvals are a separate call, and a feature some GitLab editions limit
    let approved_by: Vec<String> = match api.get(&format!("{base}/approvals")).await {
        Ok(a) => a.body["approved_by"].as_array().into_iter().flatten().filter_map(|x| x["user"]["username"].as_str().map(str::to_string)).collect(),
        Err(_) => Vec::new(),
    };
    detail_from(&api.connector.id, repo, &mr, &discussions, &approved_by, warnings)
}

/// The commits a comment on a line is anchored to
pub struct DiffRefs {
    pub base: String,
    pub start: String,
    pub head: String,
}

pub async fn diff_refs(api: &Api<'_>, repo: &str, number: u64) -> Result<DiffRefs> {
    let mr = api.get(&format!("/projects/{}/merge_requests/{number}", project(repo))).await?.body;
    let refs = &mr["diff_refs"];
    let get = |k: &str| refs[k].as_str().map(str::to_string).ok_or_else(|| error("GitLab didn't give the merge request's commits yet: try again in a moment"));
    Ok(DiffRefs { base: get("base_sha")?, start: get("start_sha")?, head: get("head_sha")? })
}

/// A discussion on a line of the merge request's version: an added line by its new number, an unchanged one by both,
/// a renamed file by both its paths.
pub async fn comment_on_line(api: &Api<'_>, repo: &str, number: u64, refs: &DiffRefs, comment: &LineComment<'_>) -> Result<()> {
    let body = discussion(refs, comment);
    let url = format!("{}/projects/{}/merge_requests/{number}/discussions", api.connector.api(), project(repo));
    api.send(Method::POST, &url, Some(&body)).await.map(drop)
}

/// The discussion's body and position. A removed line is placed by its old number alone. A range is posted on its
/// last line, the range named in the text: GitLab's own ranges need line codes this app doesn't compute.
fn discussion(refs: &DiffRefs, comment: &LineComment<'_>) -> Value {
    let text = match comment.start {
        Some((start, _)) if start != comment.line => format!("**Lines {start}–{}**\n\n{}", comment.line, comment.body),
        _ => comment.body.to_string(),
    };
    let mut body = json!({
        "body": text,
        "position": {
            "position_type": "text",
            "base_sha": refs.base,
            "start_sha": refs.start,
            "head_sha": refs.head,
            "old_path": comment.old_path.unwrap_or(comment.path),
            "new_path": comment.path,
        }
    });
    if comment.side == Side::Old {
        body["position"]["old_line"] = json!(comment.line);
    } else {
        body["position"]["new_line"] = json!(comment.line);
        if let Some(old) = comment.old_line {
            body["position"]["old_line"] = json!(old);
        }
    }
    body
}

/// A comment on the merge request as a whole
pub async fn note(api: &Api<'_>, repo: &str, number: u64, text: &str) -> Result<()> {
    let url = format!("{}/projects/{}/merge_requests/{number}/notes", api.connector.api(), project(repo));
    api.send(Method::POST, &url, Some(&json!({ "body": text }))).await.map(drop)
}

/// Approves it, at the head commit you reviewed: GitLab refuses if it moved since
pub async fn approve(api: &Api<'_>, repo: &str, number: u64, head_sha: &str) -> Result<()> {
    let url = format!("{}/projects/{}/merge_requests/{number}/approve", api.connector.api(), project(repo));
    api.send(Method::POST, &url, Some(&json!({ "sha": head_sha }))).await.map(drop)
}

/// Answers a discussion
pub async fn reply(api: &Api<'_>, repo: &str, number: u64, discussion: &str, body: &str) -> Result<()> {
    let url = format!("{}/projects/{}/merge_requests/{number}/discussions/{discussion}/notes", api.connector.api(), project(repo));
    api.send(Method::POST, &url, Some(&json!({ "body": body }))).await.map(drop)
}

fn files_from(diffs: &[Value]) -> Vec<PrFile> {
    diffs
        .iter()
        .filter_map(|d| {
            let path = d["new_path"].as_str()?.to_string();
            let old = d["old_path"].as_str().unwrap_or_default();
            let flag = |name: &str| d[name].as_bool().unwrap_or(false);
            let patch = d["diff"].as_str().filter(|p| !p.is_empty() && !flag("too_large") && !flag("collapsed")).map(str::to_string);
            let (additions, deletions) = patch.as_deref().map(count_lines).unwrap_or_default();
            Some(PrFile {
                previous_path: (flag("renamed_file") && old != path).then(|| old.to_string()),
                status: if flag("new_file") {
                    "added"
                } else if flag("deleted_file") {
                    "removed"
                } else if flag("renamed_file") {
                    "renamed"
                } else {
                    "modified"
                }
                .into(),
                path,
                additions,
                deletions,
                patch,
            })
        })
        .collect()
}

pub async fn files(api: &Api<'_>, repo: &str, number: u64) -> Result<Vec<PrFile>> {
    let base = format!("/projects/{}/merge_requests/{number}", project(repo));
    match all_pages(api, &format!("{base}/diffs")).await {
        Ok(diffs) => Ok(files_from(&diffs)),
        // A GitLab older than 15.7 has no /diffs, only /changes (one answer, the same fields under `changes`)
        Err(e) if e.message.contains("404") || e.message.contains("Not Found") => {
            let changes = api.get(&format!("{base}/changes")).await.map_err(|_| e)?.body;
            Ok(files_from(changes["changes"].as_array().map(Vec::as_slice).unwrap_or_default()))
        }
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_merge_requests_into_the_list() {
        let list = json!([
            { "iid": 12, "title": "Bump chart", "author": { "username": "ana" }, "updated_at": "u", "draft": true, "state": "opened",
              "web_url": "https://gitlab.acme.net/team/infra/charts/-/merge_requests/12", "user_notes_count": 4,
              "references": { "full": "team/infra/charts!12" } },
            { "iid": 3, "title": "Odd", "state": "merged", "web_url": "x", "references": { "full": "../x!3" } }
        ]);
        let items = summaries("c2", &list);
        assert_eq!(items.len(), 1);
        assert_eq!((items[0].repo.as_str(), items[0].number, items[0].state.as_str()), ("team/infra/charts", 12, "open"));
        assert!(items[0].draft);
        assert!(tab_query("review", "luc").unwrap().contains("reviewer_username=luc"));
        assert!(tab_query("review", "a&b").is_err());
        assert_eq!(project("team/infra/charts"), "team%2Finfra%2Fcharts");
    }

    #[test]
    fn reads_a_merge_request_with_threads_reviewers_and_pipeline() {
        let mr = json!({ "iid": 12, "title": "Bump chart", "description": "Why", "web_url": "https://gitlab.acme.net/team/charts/-/merge_requests/12",
            "state": "opened", "draft": false, "author": { "username": "ana" }, "source_branch": "bump", "target_branch": "main",
            "sha": "b".repeat(40), "source_project_id": 7, "target_project_id": 7, "changes_count": "3",
            "reviewers": [ { "username": "luc" }, { "username": "bo" } ], "head_pipeline": { "status": "running" } });
        let discussions = vec![
            json!({ "id": "d1", "notes": [
                { "id": 101, "type": "DiffNote", "system": false, "resolvable": true, "resolved": false, "body": "Pin it?",
                  "author": { "username": "bo" }, "created_at": "t", "position": { "new_path": "values.yaml", "old_path": "values.yaml", "new_line": 12, "old_line": null, "head_sha": "b".repeat(40) } },
                { "id": 102, "system": false, "resolvable": true, "resolved": false, "body": "Agreed", "author": { "username": "ana" }, "created_at": "t" }
            ] }),
            json!({ "id": "d2", "notes": [ { "id": 103, "system": true, "body": "added 1 commit" } ] }),
            json!({ "id": "d3", "notes": [ { "id": 104, "system": false, "body": "LGTM overall", "author": { "username": "bo" } } ] }),
            json!({ "id": "d4", "notes": [ { "id": 105, "system": false, "resolvable": true, "resolved": true, "body": "old",
                "position": { "new_path": "a.rs", "old_path": "a.rs", "new_line": null, "old_line": 4, "head_sha": "c".repeat(40) } } ] })
        ];
        let pr = detail_from("c2", "team/charts", &mr, &discussions, &["bo".to_string()], vec![]).unwrap();
        assert_eq!(pr.head_sha, "b".repeat(40));
        assert_eq!(pr.checks.as_deref(), Some("PENDING"));
        assert_eq!(pr.changed_files, 3);
        assert_eq!(pr.reviewers, vec![
            Reviewer { name: "bo".into(), state: "APPROVED".into() },
            Reviewer { name: "luc".into(), state: "REQUESTED".into() },
        ]);
        assert_eq!(pr.threads.len(), 2);
        assert_eq!((pr.threads[0].path.as_str(), pr.threads[0].line, pr.threads[0].resolved), ("values.yaml", Some(12), false));
        assert_eq!(pr.threads[0].comments.len(), 2);
        assert_eq!(pr.threads[0].comments[0].url, "https://gitlab.acme.net/team/charts/-/merge_requests/12#note_101");
        assert!(pr.threads[1].resolved && pr.threads[1].outdated);
        assert_eq!((pr.threads[1].line, pr.threads[1].side), (Some(4), Side::Old));
        assert_eq!(pr.threads[0].side, Side::New);
        assert!(!pr.threads[0].outdated);
    }

    #[test]
    fn places_discussions_on_added_unchanged_and_removed_lines() {
        let refs = DiffRefs { base: "b".into(), start: "s".into(), head: "h".into() };
        let added = LineComment { path: "a.rs", line: 4, body: "x", old_line: None, old_path: None, side: Side::New, start: None };
        let p = &discussion(&refs, &added)["position"];
        assert_eq!((p["new_line"].as_u64(), p.get("old_line").is_none()), (Some(4), true));
        let unchanged = LineComment { old_line: Some(3), ..added };
        assert_eq!(discussion(&refs, &unchanged)["position"]["old_line"], 3);
        let removed = LineComment { side: Side::Old, old_path: Some("old.rs"), ..added };
        let p = &discussion(&refs, &removed)["position"];
        assert_eq!((p["old_line"].as_u64(), p.get("new_line").is_none(), p["old_path"].as_str()), (Some(4), true, Some("old.rs")));
        let range = LineComment { line: 9, start: Some((7, Side::New)), ..added };
        let d = discussion(&refs, &range);
        assert_eq!(d["body"], "**Lines 7–9**\n\nx");
        assert_eq!(d["position"]["new_line"], 9);
    }

    #[test]
    fn reads_diffs_into_files() {
        let files = files_from(&[
            json!({ "old_path": "a.rs", "new_path": "a.rs", "diff": "@@ -1 +1,2 @@\n-a\n+b\n+c\n", "new_file": false, "renamed_file": false, "deleted_file": false }),
            json!({ "old_path": "old.rs", "new_path": "new.rs", "diff": "", "renamed_file": true }),
            json!({ "old_path": "big.json", "new_path": "big.json", "diff": "", "too_large": true }),
            json!({ "old_path": "x", "new_path": "x", "diff": "@@ -0,0 +1 @@\n+x", "new_file": true }),
        ]);
        assert_eq!((files[0].additions, files[0].deletions, files[0].status.as_str()), (2, 1, "modified"));
        assert_eq!((files[1].status.as_str(), files[1].previous_path.as_deref()), ("renamed", Some("old.rs")));
        assert_eq!(files[2].patch, None);
        assert_eq!(files[3].status, "added");
        assert_eq!(checks_of(Some("success")).as_deref(), Some("SUCCESS"));
        assert_eq!(checks_of(Some("skipped")), None);
    }
}
