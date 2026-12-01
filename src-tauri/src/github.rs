//! GitHub: the token, and the calls PR Reviewer makes to read pull requests.
//!
//! The interface makes no network calls: everything goes through here, and the token never reaches it. The token is a
//! fine-grained personal access token kept in Credential Manager. REST serves the lists and the files (with their ETag,
//! so polling costs little against the rate limit), GraphQL the pull request itself: REST doesn't say whether a review
//! thread is resolved.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use keyring::Entry;
use reqwest::header::{ACCEPT, ETAG, HeaderMap, IF_NONE_MATCH};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::error::{AppError, Result};

const KEYRING_SERVICE: &str = "com.prreviewer.app";
const KEYRING_USER: &str = "github";
const API: &str = "https://api.github.com";
/// Pages of 100 files read at most (GitHub lists 3000 files at most)
const MAX_FILE_PAGES: usize = 30;

pub fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(concat!("PR-Reviewer/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(20))
        .build()
        .expect("failed to build HTTP client")
}

/// What GitHub answered before, by URL, with its ETag: a 304 costs nothing against the rate limit.
#[derive(Default)]
pub struct GitHub {
    cache: Mutex<HashMap<String, (String, Value)>>,
}

impl GitHub {
    fn cached(&self, url: &str) -> Option<(String, Value)> {
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).get(url).cloned()
    }

    fn keep(&self, url: &str, etag: String, value: &Value) {
        let mut cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        if cache.len() > 500 {
            cache.clear();
        }
        cache.insert(url.to_string(), (etag, value.clone()));
    }

    fn forget_all(&self) {
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

#[derive(Serialize, Deserialize)]
struct Saved {
    token: String,
    login: String,
}

fn error(message: impl Into<String>) -> AppError {
    AppError::new("github", message)
}

fn keychain(e: keyring::Error) -> AppError {
    AppError::new("keychain", e.to_string())
}

fn entry() -> Result<Entry> {
    Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(keychain)
}

fn load() -> Result<Option<Saved>> {
    match entry()?.get_password() {
        Ok(json) => serde_json::from_str(&json).map(Some).map_err(|e| AppError::new("keychain", format!("The GitHub token is unreadable: {e}"))),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(keychain(e)),
    }
}

fn token() -> Result<String> {
    load()?.map(|s| s.token).ok_or_else(|| AppError::new("githubAuth", "Paste a GitHub token in Settings › Accounts"))
}

/// `owner/name`, as GitHub allows them, and a number of 1 or more: they end up in URLs and git commands.
pub fn check_pr(repo: &str, number: u64) -> Result<()> {
    check_repo(repo)?;
    if number == 0 {
        return Err(AppError::invalid("Invalid pull request number"));
    }
    Ok(())
}

pub fn check_repo(repo: &str) -> Result<()> {
    let name_ok = |s: &str| {
        !s.is_empty() && s.len() <= 100 && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    };
    match repo.split_once('/') {
        Some((owner, name)) if name_ok(owner) && name_ok(name) => Ok(()),
        _ => Err(AppError::invalid("A repository looks like owner/name")),
    }
}

/// Why GitHub refused a call, in words: a token it doesn't take, the rate limit, or a permission the token lacks
/// (GitHub names the permissions it wanted in `X-Accepted-GitHub-Permissions`).
fn refusal(status: StatusCode, headers: &HeaderMap, body: &Value) -> AppError {
    let said = body["message"].as_str().unwrap_or_default();
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    match status {
        StatusCode::UNAUTHORIZED => AppError::new("githubAuth", "GitHub refused the token: paste a new one in Settings › Accounts"),
        StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS if header("x-ratelimit-remaining") == "0" || said.contains("rate limit") => {
            error("GitHub's rate limit is reached for now: try again in a few minutes")
        }
        _ => {
            let wanted = header("x-accepted-github-permissions");
            let mut message = if said.is_empty() { format!("GitHub answered {status}") } else { format!("GitHub: {said}") };
            if !wanted.is_empty() {
                message.push_str(&format!(". The token needs these permissions: {wanted}"));
            } else if status == StatusCode::NOT_FOUND {
                message.push_str(". The token may not cover this repository");
            }
            error(message)
        }
    }
}

fn network(e: reqwest::Error) -> AppError {
    if e.is_connect() || e.is_timeout() {
        AppError::new("network", "Couldn't reach GitHub. Check your connection.")
    } else {
        AppError::new("network", e.to_string())
    }
}

async fn rest(http: &reqwest::Client, gh: &GitHub, token: &str, method: Method, path: &str, body: Option<Value>) -> Result<Value> {
    let url = format!("{API}{path}");
    let mut request = http
        .request(method.clone(), &url)
        .bearer_auth(token)
        .header(ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28");
    let cached = if method == Method::GET { gh.cached(&url) } else { None };
    if let Some((etag, _)) = &cached {
        request = request.header(IF_NONE_MATCH, etag);
    }
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await.map_err(network)?;
    let status = response.status();
    if status == StatusCode::NOT_MODIFIED
        && let Some((_, value)) = cached
    {
        return Ok(value);
    }
    let headers = response.headers().clone();
    let value: Value = response.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(refusal(status, &headers, &value));
    }
    if method == Method::GET
        && let Some(etag) = headers.get(ETAG).and_then(|v| v.to_str().ok())
    {
        gh.keep(&url, etag.to_string(), &value);
    }
    Ok(value)
}

/// A GraphQL query: its `data`, and the errors GitHub gave next to it (a field the token may not read comes back as
/// null with an error, the rest of the answer being fine).
async fn graphql(http: &reqwest::Client, token: &str, query: &str, variables: Value) -> Result<(Value, Vec<String>)> {
    let response = http
        .post(format!("{API}/graphql"))
        .bearer_auth(token)
        .json(&json!({ "query": query, "variables": variables }))
        .send()
        .await
        .map_err(network)?;
    let status = response.status();
    let headers = response.headers().clone();
    let value: Value = response.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(refusal(status, &headers, &value));
    }
    let errors = value["errors"].as_array().map(|list| list.iter().filter_map(|e| e["message"].as_str().map(str::to_string)).collect()).unwrap_or_default();
    Ok((value["data"].clone(), errors))
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitHubUser {
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
}

fn user_from(v: &Value) -> Result<GitHubUser> {
    Ok(GitHubUser {
        login: v["login"].as_str().ok_or_else(|| error("GitHub didn't say who the token belongs to"))?.to_string(),
        name: v["name"].as_str().map(str::to_string),
        avatar_url: v["avatar_url"].as_str().map(str::to_string),
    })
}

/// Checks the token with GitHub, then keeps it in Credential Manager.
#[tauri::command]
pub async fn github_sign_in(http: tauri::State<'_, reqwest::Client>, gh: tauri::State<'_, GitHub>, token: String) -> Result<GitHubUser> {
    let token = token.trim().to_string();
    if token.is_empty() || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(AppError::invalid("Paste the token as GitHub showed it"));
    }
    gh.forget_all();
    let user = user_from(&rest(&http, &gh, &token, Method::GET, "/user", None).await?)?;
    let saved = Saved { token, login: user.login.clone() };
    let json = serde_json::to_string(&saved).map_err(|e| AppError::new("keychain", e.to_string()))?;
    entry()?.set_password(&json).map_err(keychain)?;
    Ok(user)
}

/// Who the saved token belongs to; None without one.
#[tauri::command]
pub async fn github_session(http: tauri::State<'_, reqwest::Client>, gh: tauri::State<'_, GitHub>) -> Result<Option<GitHubUser>> {
    let Some(saved) = load()? else { return Ok(None) };
    user_from(&rest(&http, &gh, &saved.token, Method::GET, "/user", None).await?).map(Some)
}

#[tauri::command]
pub fn github_sign_out(gh: tauri::State<'_, GitHub>) -> Result<()> {
    gh.forget_all();
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(keychain(e)),
    }
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrSummary {
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub author: Option<String>,
    pub updated_at: String,
    pub draft: bool,
    /// `open`, `closed` or `merged`
    pub state: String,
    pub url: String,
    pub comments: u64,
}

/// `https://api.github.com/repos/acme/shop` → `acme/shop`
fn repo_of(url: &str) -> Option<String> {
    let rest = url.strip_prefix(&format!("{API}/repos/"))?;
    check_repo(rest).ok()?;
    Some(rest.to_string())
}

fn summaries(search: &Value) -> Vec<PrSummary> {
    let Some(items) = search["items"].as_array() else { return Vec::new() };
    items
        .iter()
        .filter_map(|item| {
            let repo = repo_of(item["repository_url"].as_str()?)?;
            let merged = !item["pull_request"]["merged_at"].is_null();
            Some(PrSummary {
                repo,
                number: item["number"].as_u64()?,
                title: item["title"].as_str()?.to_string(),
                author: item["user"]["login"].as_str().map(str::to_string),
                updated_at: item["updated_at"].as_str().unwrap_or_default().to_string(),
                draft: item["draft"].as_bool().unwrap_or(false),
                state: if merged { "merged".into() } else { item["state"].as_str().unwrap_or("open").to_string() },
                url: item["html_url"].as_str()?.to_string(),
                comments: item["comments"].as_u64().unwrap_or(0),
            })
        })
        .collect()
}

/// The search behind each tab of the list.
fn tab_query(tab: &str) -> Result<&'static str> {
    Ok(match tab {
        "review" => "is:pr is:open archived:false review-requested:@me",
        "mine" => "is:pr is:open archived:false author:@me",
        "done" => "is:pr is:closed reviewed-by:@me",
        _ => return Err(AppError::invalid("Unknown list")),
    })
}

/// A tab of the list: pull requests found by a GitHub search, latest first.
#[tauri::command]
pub async fn pr_list(http: tauri::State<'_, reqwest::Client>, gh: tauri::State<'_, GitHub>, tab: String) -> Result<Vec<PrSummary>> {
    let query = tab_query(&tab)?;
    let url = reqwest::Url::parse_with_params(
        "http://x/search/issues",
        &[("q", query), ("sort", "updated"), ("order", "desc"), ("per_page", "50")],
    )
    .map_err(|e| error(e.to_string()))?;
    let path = format!("{}?{}", url.path(), url.query().unwrap_or_default());
    Ok(summaries(&rest(&http, &gh, &token()?, Method::GET, &path, None).await?))
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Reviewer {
    pub name: String,
    /// `REQUESTED`, or the state of their latest review: `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`…
    pub state: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThreadComment {
    pub id: String,
    pub database_id: Option<u64>,
    pub author: Option<String>,
    pub body: String,
    pub created_at: String,
    pub url: String,
}

/// A review thread: comments people left on a line.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub path: String,
    /// None when the line is no longer in the diff
    pub line: Option<u64>,
    pub start_line: Option<u64>,
    pub resolved: bool,
    pub outdated: bool,
    pub diff_hunk: Option<String>,
    pub comments: Vec<ThreadComment>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrDetail {
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub body: String,
    pub url: String,
    /// `OPEN`, `CLOSED` or `MERGED`
    pub state: String,
    pub draft: bool,
    pub author: Option<String>,
    pub head_ref: String,
    pub head_sha: String,
    pub base_ref: String,
    /// From a fork
    pub cross_repository: bool,
    pub additions: u64,
    pub deletions: u64,
    pub changed_files: u64,
    pub created_at: String,
    pub updated_at: String,
    pub review_decision: Option<String>,
    pub reviewers: Vec<Reviewer>,
    /// The head commit's checks together: `SUCCESS`, `FAILURE`, `PENDING`, `ERROR`, `EXPECTED`; None when it has none
    /// or the token can't read them
    pub checks: Option<String>,
    pub threads: Vec<Thread>,
    /// What GitHub couldn't give (a part the token may not read)
    pub warnings: Vec<String>,
}

const PR_QUERY: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number title body url state isDraft createdAt updatedAt
      additions deletions changedFiles
      author { login }
      headRefName headRefOid baseRefName isCrossRepository reviewDecision
      reviewRequests(first: 30) { nodes { requestedReviewer { ... on User { login } ... on Team { name } ... on Bot { login } } } }
      latestReviews(first: 30) { nodes { author { login } state } }
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      reviewThreads(first: 100) {
        nodes {
          id isResolved isOutdated path line startLine
          comments(first: 50) { nodes { id databaseId author { login } body createdAt url diffHunk } }
        }
      }
    }
  }
}"#;

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

fn detail_from(repo: &str, data: &Value, warnings: Vec<String>) -> Result<PrDetail> {
    let pr = &data["repository"]["pullRequest"];
    if pr.is_null() {
        let why = if warnings.is_empty() { "GitHub didn't find this pull request".to_string() } else { format!("GitHub: {}", warnings.join("; ")) };
        return Err(error(why));
    }
    let mut reviewers: Vec<Reviewer> = Vec::new();
    for node in pr["latestReviews"]["nodes"].as_array().into_iter().flatten() {
        if let Some(login) = node["author"]["login"].as_str() {
            reviewers.push(Reviewer { name: login.to_string(), state: text(&node["state"]) });
        }
    }
    for node in pr["reviewRequests"]["nodes"].as_array().into_iter().flatten() {
        let who = &node["requestedReviewer"];
        if let Some(name) = who["login"].as_str().or(who["name"].as_str()) {
            reviewers.retain(|r| r.name != name);
            reviewers.push(Reviewer { name: name.to_string(), state: "REQUESTED".into() });
        }
    }
    let threads = pr["reviewThreads"]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| {
            let comments: Vec<ThreadComment> = t["comments"]["nodes"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|c| ThreadComment {
                    id: text(&c["id"]),
                    database_id: c["databaseId"].as_u64(),
                    author: c["author"]["login"].as_str().map(str::to_string),
                    body: text(&c["body"]),
                    created_at: text(&c["createdAt"]),
                    url: text(&c["url"]),
                })
                .collect();
            Thread {
                id: text(&t["id"]),
                path: text(&t["path"]),
                line: t["line"].as_u64(),
                start_line: t["startLine"].as_u64(),
                resolved: t["isResolved"].as_bool().unwrap_or(false),
                outdated: t["isOutdated"].as_bool().unwrap_or(false),
                diff_hunk: t["comments"]["nodes"][0]["diffHunk"].as_str().map(str::to_string),
                comments,
            }
        })
        .collect();
    Ok(PrDetail {
        repo: repo.to_string(),
        number: pr["number"].as_u64().unwrap_or_default(),
        title: text(&pr["title"]),
        body: text(&pr["body"]),
        url: text(&pr["url"]),
        state: text(&pr["state"]),
        draft: pr["isDraft"].as_bool().unwrap_or(false),
        author: pr["author"]["login"].as_str().map(str::to_string),
        head_ref: text(&pr["headRefName"]),
        head_sha: text(&pr["headRefOid"]),
        base_ref: text(&pr["baseRefName"]),
        cross_repository: pr["isCrossRepository"].as_bool().unwrap_or(false),
        additions: pr["additions"].as_u64().unwrap_or_default(),
        deletions: pr["deletions"].as_u64().unwrap_or_default(),
        changed_files: pr["changedFiles"].as_u64().unwrap_or_default(),
        created_at: text(&pr["createdAt"]),
        updated_at: text(&pr["updatedAt"]),
        review_decision: pr["reviewDecision"].as_str().map(str::to_string),
        reviewers,
        checks: pr["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"].as_str().map(str::to_string),
        threads,
        warnings,
    })
}

/// The pull request: what it is, its reviewers, its checks and its review threads.
#[tauri::command]
pub async fn pr_detail(http: tauri::State<'_, reqwest::Client>, repo: String, number: u64) -> Result<PrDetail> {
    check_pr(&repo, number)?;
    let (owner, name) = repo.split_once('/').unwrap_or_default();
    let (data, errors) = graphql(&http, &token()?, PR_QUERY, json!({ "owner": owner, "name": name, "number": number })).await?;
    detail_from(&repo, &data, errors)
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrFile {
    pub path: String,
    pub previous_path: Option<String>,
    /// `added`, `removed`, `modified`, `renamed`…
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
    /// The unified diff; None for a binary file or one too large for GitHub to show
    pub patch: Option<String>,
}

fn files_from(page: &Value) -> Vec<PrFile> {
    page.as_array()
        .into_iter()
        .flatten()
        .filter_map(|f| {
            Some(PrFile {
                path: f["filename"].as_str()?.to_string(),
                previous_path: f["previous_filename"].as_str().map(str::to_string),
                status: text(&f["status"]),
                additions: f["additions"].as_u64().unwrap_or_default(),
                deletions: f["deletions"].as_u64().unwrap_or_default(),
                patch: f["patch"].as_str().map(str::to_string),
            })
        })
        .collect()
}

/// The files the pull request changes, with their diffs.
#[tauri::command]
pub async fn pr_files(http: tauri::State<'_, reqwest::Client>, gh: tauri::State<'_, GitHub>, repo: String, number: u64) -> Result<Vec<PrFile>> {
    check_pr(&repo, number)?;
    let token = token()?;
    let mut files = Vec::new();
    for page in 1..=MAX_FILE_PAGES {
        let path = format!("/repos/{repo}/pulls/{number}/files?per_page=100&page={page}");
        let batch = files_from(&rest(&http, &gh, &token, Method::GET, &path, None).await?);
        let last = batch.len() < 100;
        files.extend(batch);
        if last {
            break;
        }
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_search_into_the_list() {
        let search = json!({ "items": [
            { "repository_url": "https://api.github.com/repos/acme/shop", "number": 412, "title": "Pin the image digest",
              "user": { "login": "ana" }, "updated_at": "2026-11-30T10:00:00Z", "draft": false, "state": "open",
              "html_url": "https://github.com/acme/shop/pull/412", "comments": 3, "pull_request": { "merged_at": null } },
            { "repository_url": "https://api.github.com/repos/acme/infra", "number": 9, "title": "Old one",
              "user": { "login": "bo" }, "updated_at": "2026-11-01T10:00:00Z", "state": "closed",
              "html_url": "https://github.com/acme/infra/pull/9", "pull_request": { "merged_at": "2026-11-02T00:00:00Z" } },
            { "repository_url": "https://evil.example/repos/x/y", "number": 1, "title": "?", "html_url": "x" }
        ]});
        let list = summaries(&search);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].repo, "acme/shop");
        assert_eq!(list[0].state, "open");
        assert_eq!(list[1].state, "merged");
        assert!(tab_query("review").unwrap().contains("review-requested:@me"));
        assert!(tab_query("everything").is_err());
    }

    #[test]
    fn reads_a_pull_request_with_its_reviewers_checks_and_threads() {
        let data = json!({ "repository": { "pullRequest": {
            "number": 412, "title": "Pin the image digest", "body": "Why", "url": "https://github.com/acme/shop/pull/412",
            "state": "OPEN", "isDraft": false, "createdAt": "c", "updatedAt": "u", "additions": 18, "deletions": 16,
            "changedFiles": 16, "author": { "login": "ana" }, "headRefName": "pin", "headRefOid": "a".repeat(40),
            "baseRefName": "main", "isCrossRepository": false, "reviewDecision": "REVIEW_REQUIRED",
            "reviewRequests": { "nodes": [ { "requestedReviewer": { "login": "luc" } }, { "requestedReviewer": { "name": "platform" } } ] },
            "latestReviews": { "nodes": [ { "author": { "login": "luc" }, "state": "COMMENTED" }, { "author": { "login": "bo" }, "state": "APPROVED" } ] },
            "commits": { "nodes": [ { "commit": { "statusCheckRollup": { "state": "FAILURE" } } } ] },
            "reviewThreads": { "nodes": [ {
                "id": "T1", "isResolved": false, "isOutdated": false, "path": "values.yaml", "line": 12, "startLine": null,
                "comments": { "nodes": [ { "id": "C1", "databaseId": 77, "author": { "login": "bo" }, "body": "Pin it?",
                    "createdAt": "t", "url": "https://github.com/acme/shop/pull/412#discussion_r77", "diffHunk": "@@ -10,3 +10,3 @@" } ] }
            } ] }
        }}});
        let pr = detail_from("acme/shop", &data, vec![]).unwrap();
        assert_eq!(pr.head_sha.len(), 40);
        assert_eq!(pr.checks.as_deref(), Some("FAILURE"));
        // Asked again after reviewing: requested again
        assert_eq!(pr.reviewers, vec![
            Reviewer { name: "bo".into(), state: "APPROVED".into() },
            Reviewer { name: "luc".into(), state: "REQUESTED".into() },
            Reviewer { name: "platform".into(), state: "REQUESTED".into() },
        ]);
        assert_eq!(pr.threads[0].line, Some(12));
        assert_eq!(pr.threads[0].comments[0].database_id, Some(77));
        assert_eq!(pr.threads[0].diff_hunk.as_deref(), Some("@@ -10,3 +10,3 @@"));
    }

    #[test]
    fn keeps_what_it_got_when_a_part_is_refused_and_fails_without_the_pull_request() {
        let partial = json!({ "repository": { "pullRequest": { "number": 1, "title": "x", "commits": { "nodes": [ { "commit": { "statusCheckRollup": null } } ] } } } });
        let pr = detail_from("acme/shop", &partial, vec!["Resource not accessible by personal access token".into()]).unwrap();
        assert_eq!(pr.checks, None);
        assert_eq!(pr.warnings.len(), 1);

        let missing = json!({ "repository": { "pullRequest": null } });
        let e = detail_from("acme/shop", &missing, vec!["Could not resolve to a PullRequest".into()]).unwrap_err();
        assert!(e.message.contains("Could not resolve"));
    }

    #[test]
    fn reads_files_and_says_what_permission_is_missing() {
        let files = files_from(&json!([
            { "filename": "a.rs", "status": "modified", "additions": 1, "deletions": 1, "patch": "@@ -1 +1 @@\n-a\n+b" },
            { "filename": "logo.png", "status": "added", "additions": 0, "deletions": 0 },
            { "filename": "new.rs", "previous_filename": "old.rs", "status": "renamed" }
        ]));
        assert_eq!(files.len(), 3);
        assert_eq!(files[1].patch, None);
        assert_eq!(files[2].previous_path.as_deref(), Some("old.rs"));

        let mut headers = HeaderMap::new();
        headers.insert("x-accepted-github-permissions", "pull_requests=read".parse().unwrap());
        let e = refusal(StatusCode::FORBIDDEN, &headers, &json!({ "message": "Resource not accessible by personal access token" }));
        assert!(e.message.contains("pull_requests=read"), "{}", e.message);
        let mut limited = HeaderMap::new();
        limited.insert("x-ratelimit-remaining", "0".parse().unwrap());
        assert!(refusal(StatusCode::FORBIDDEN, &limited, &json!({})).message.contains("rate limit"));
        assert_eq!(refusal(StatusCode::UNAUTHORIZED, &HeaderMap::new(), &json!({})).kind, "githubAuth");
    }

    #[test]
    fn takes_only_plain_repository_names() {
        assert!(check_pr("acme/shop", 1).is_ok());
        assert!(check_pr("acme/shop", 0).is_err());
        for bad in ["acme", "acme/", "/shop", "acme/../x", "acme/shop/x", "acme/.git", "a b/c"] {
            assert!(check_repo(bad).is_err(), "{bad}");
        }
    }
}
