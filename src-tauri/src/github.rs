//! GitHub and GitHub Enterprise: how Difflet reads pull requests there.
//!
//! REST serves the lists and the files (with their ETag, so polling costs little against the rate limit), GraphQL the
//! pull request itself: REST doesn't say whether a review thread is resolved. The same calls work on github.com,
//! `*.ghe.com` and a GitHub Enterprise server; only the addresses differ (see `Connector::api`).

use reqwest::Method;
use serde_json::{Value, json};

use crate::error::{AppError, Result};
use crate::forge::{Api, Kind, PrDetail, PrFile, PrSummary, Reviewer, Thread, ThreadComment, User, check_repo};
use crate::db::Side;
use crate::review::{LineComment, Verdict};

/// Pages of 100 files read at most (GitHub lists 3000 files at most)
const MAX_FILE_PAGES: usize = 30;

fn error(message: impl Into<String>) -> AppError {
    AppError::new("forge", message)
}

pub async fn user(api: &Api<'_>) -> Result<User> {
    let v = api.get("/user").await?.body;
    Ok(User {
        login: v["login"].as_str().ok_or_else(|| error("GitHub didn't say who the token belongs to"))?.to_string(),
        name: v["name"].as_str().map(str::to_string),
    })
}

/// `https://api.github.com/repos/acme/shop` → `acme/shop`, for this connector's API only
fn repo_of(api_base: &str, url: &str) -> Option<String> {
    let rest = url.strip_prefix(&format!("{api_base}/repos/"))?;
    check_repo(Kind::Github, rest).ok()?;
    Some(rest.to_string())
}

fn summaries(connector: &str, api_base: &str, search: &Value) -> Vec<PrSummary> {
    let Some(items) = search["items"].as_array() else { return Vec::new() };
    items
        .iter()
        .filter_map(|item| {
            let repo = repo_of(api_base, item["repository_url"].as_str()?)?;
            let merged = !item["pull_request"]["merged_at"].is_null();
            Some(PrSummary {
                connector: connector.to_string(),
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
pub async fn list(api: &Api<'_>, tab: &str) -> Result<Vec<PrSummary>> {
    let query = tab_query(tab)?;
    let url = reqwest::Url::parse_with_params("http://x/search/issues", &[("q", query), ("sort", "updated"), ("order", "desc"), ("per_page", "50")])
        .map_err(|e| error(e.to_string()))?;
    let path = format!("{}?{}", url.path(), url.query().unwrap_or_default());
    let found = api.get(&path).await?.body;
    Ok(summaries(&api.connector.id, &api.connector.api(), &found))
}

const PR_QUERY: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number title body url state isDraft createdAt updatedAt
      additions deletions changedFiles
      author { login }
      headRefName headRefOid baseRefName isCrossRepository reviewDecision
      reviewRequests(first: 30) { nodes { requestedReviewer { ... on User { login } ... on Team { name } } } }
      latestReviews(first: 30) { nodes { author { login } state } }
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      reviewThreads(first: 100) {
        nodes {
          id isResolved isOutdated path line startLine diffSide
          comments(first: 50) { nodes { id author { login } body createdAt url diffHunk } }
        }
      }
    }
  }
}"#;

/// Without the fields an older GitHub Enterprise server may not know: one unknown field fails the whole query there
const PR_QUERY_PLAIN: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number title body url state isDraft createdAt updatedAt
      additions deletions changedFiles
      author { login }
      headRefName headRefOid baseRefName isCrossRepository
      reviewThreads(first: 100) {
        nodes {
          id isResolved isOutdated path line diffSide
          comments(first: 50) { nodes { id author { login } body createdAt url diffHunk } }
        }
      }
    }
  }
}"#;

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

fn detail_from(connector: &str, repo: &str, data: &Value, warnings: Vec<String>) -> Result<PrDetail> {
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
        .map(|t| Thread {
            id: text(&t["id"]),
            path: text(&t["path"]),
            line: t["line"].as_u64(),
            // A thread on a removed line counts in the base version
            side: if t["diffSide"] == "LEFT" { Side::Old } else { Side::New },
            start_line: t["startLine"].as_u64(),
            resolved: t["isResolved"].as_bool().unwrap_or(false),
            outdated: t["isOutdated"].as_bool().unwrap_or(false),
            diff_hunk: t["comments"]["nodes"][0]["diffHunk"].as_str().map(str::to_string),
            comments: t["comments"]["nodes"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|c| ThreadComment {
                    id: text(&c["id"]),
                    author: c["author"]["login"].as_str().map(str::to_string),
                    body: text(&c["body"]),
                    created_at: text(&c["createdAt"]),
                    url: text(&c["url"]),
                })
                .collect(),
        })
        .collect();
    Ok(PrDetail {
        connector: connector.to_string(),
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

/// A GraphQL query: its `data`, and the errors GitHub gave next to it (a field the token may not read comes back as
/// null with an error, the rest of the answer being fine).
async fn graphql(api: &Api<'_>, query: &str, variables: Value) -> Result<(Value, Vec<String>)> {
    let body = json!({ "query": query, "variables": variables });
    let value = api.send(Method::POST, &api.connector.graphql(), Some(&body)).await?.body;
    let errors = value["errors"].as_array().map(|list| list.iter().filter_map(|e| e["message"].as_str().map(str::to_string)).collect()).unwrap_or_default();
    Ok((value["data"].clone(), errors))
}

/// The pull request: what it is, its reviewers, its checks and its review threads.
pub async fn detail(api: &Api<'_>, repo: &str, number: u64) -> Result<PrDetail> {
    let (owner, name) = repo.split_once('/').unwrap_or_default();
    let vars = json!({ "owner": owner, "name": name, "number": number });
    let (data, errors) = graphql(api, PR_QUERY, vars.clone()).await?;
    let unknown_field = errors.iter().any(|e| e.contains("doesn't exist on type") || e.contains("undefinedField"));
    if data.is_null() && unknown_field && !api.connector.is_github_com() {
        // An older server refuses the whole query over a field it doesn't know: ask again without the newer ones
        let (data, mut more) = graphql(api, PR_QUERY_PLAIN, vars).await?;
        more.push("This GitHub Enterprise server doesn't give reviewers or checks to Difflet".into());
        return detail_from(&api.connector.id, repo, &data, more);
    }
    detail_from(&api.connector.id, repo, &data, errors)
}

/// A comment of a review as GitHub takes it: on a line of the pull request's version (RIGHT) or of the base's (LEFT, a
/// removed line), or on a range that ends there
fn review_comment(c: &LineComment<'_>) -> Value {
    let side = |s: Side| if s == Side::Old { "LEFT" } else { "RIGHT" };
    let mut v = json!({ "path": c.path, "line": c.line, "side": side(c.side), "body": c.body });
    if let Some((start, start_side)) = c.start {
        v["start_line"] = json!(start);
        v["start_side"] = json!(side(start_side));
    }
    v
}

/// Sends a review in one call: its text, its comments on lines of the pull request's version, and the verdict.
pub async fn submit(api: &Api<'_>, repo: &str, number: u64, head_sha: &str, verdict: Verdict, text: &str, comments: &[&LineComment<'_>]) -> Result<Option<String>> {
    let event = match verdict {
        Verdict::Comment => "COMMENT",
        Verdict::RequestChanges => "REQUEST_CHANGES",
        Verdict::Approve => "APPROVE",
    };
    let comments: Vec<Value> = comments.iter().map(|c| review_comment(c)).collect();
    let mut body = json!({ "commit_id": head_sha, "event": event, "comments": comments });
    if !text.is_empty() {
        body["body"] = json!(text);
    }
    let url = format!("{}/repos/{repo}/pulls/{number}/reviews", api.connector.api());
    let answer = api.send(Method::POST, &url, Some(&body)).await?.body;
    Ok(answer["html_url"].as_str().map(str::to_string))
}

/// Answers a review thread (REST answers a comment, not a thread: GraphQL does)
pub async fn reply(api: &Api<'_>, thread: &str, body: &str) -> Result<()> {
    let query = "mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { id } } }";
    let (data, errors) = graphql(api, query, json!({ "thread": thread, "body": body })).await?;
    if data["addPullRequestReviewThreadReply"]["comment"]["id"].is_null() {
        return Err(error(if errors.is_empty() { "GitHub didn't take the reply".to_string() } else { format!("GitHub: {}", errors.join("; ")) }));
    }
    Ok(())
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
pub async fn files(api: &Api<'_>, repo: &str, number: u64) -> Result<Vec<PrFile>> {
    let mut files = Vec::new();
    for page in 1..=MAX_FILE_PAGES {
        let batch = files_from(&api.get(&format!("/repos/{repo}/pulls/{number}/files?per_page=100&page={page}")).await?.body);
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
            { "repository_url": "https://git.acme.net/api/v3/repos/acme/shop", "number": 412, "title": "Pin the image digest",
              "user": { "login": "ana" }, "updated_at": "2026-11-30T10:00:00Z", "draft": false, "state": "open",
              "html_url": "https://git.acme.net/acme/shop/pull/412", "comments": 3, "pull_request": { "merged_at": null } },
            { "repository_url": "https://git.acme.net/api/v3/repos/acme/infra", "number": 9, "title": "Old one",
              "user": { "login": "bo" }, "updated_at": "2026-11-01T10:00:00Z", "state": "closed",
              "html_url": "https://git.acme.net/acme/infra/pull/9", "pull_request": { "merged_at": "2026-11-02T00:00:00Z" } },
            { "repository_url": "https://evil.example/repos/x/y", "number": 1, "title": "?", "html_url": "x" }
        ]});
        let list = summaries("c1", "https://git.acme.net/api/v3", &search);
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].connector.as_str(), list[0].repo.as_str()), ("c1", "acme/shop"));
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
                "id": "T1", "isResolved": false, "isOutdated": false, "path": "values.yaml", "line": 12, "startLine": null, "diffSide": "LEFT",
                "comments": { "nodes": [ { "id": "C1", "author": { "login": "bo" }, "body": "Pin it?",
                    "createdAt": "t", "url": "https://github.com/acme/shop/pull/412#discussion_r77", "diffHunk": "@@ -10,3 +10,3 @@" } ] }
            } ] }
        }}});
        let pr = detail_from("c1", "acme/shop", &data, vec![]).unwrap();
        assert_eq!(pr.head_sha.len(), 40);
        assert_eq!(pr.checks.as_deref(), Some("FAILURE"));
        // Asked again after reviewing: requested again
        assert_eq!(pr.reviewers, vec![
            Reviewer { name: "bo".into(), state: "APPROVED".into() },
            Reviewer { name: "luc".into(), state: "REQUESTED".into() },
            Reviewer { name: "platform".into(), state: "REQUESTED".into() },
        ]);
        assert_eq!((pr.threads[0].line, pr.threads[0].side), (Some(12), Side::Old));
        assert_eq!(pr.threads[0].diff_hunk.as_deref(), Some("@@ -10,3 +10,3 @@"));
    }

    #[test]
    fn keeps_what_it_got_when_a_part_is_refused_and_fails_without_the_pull_request() {
        let partial = json!({ "repository": { "pullRequest": { "number": 1, "title": "x", "commits": { "nodes": [ { "commit": { "statusCheckRollup": null } } ] } } } });
        let pr = detail_from("c1", "acme/shop", &partial, vec!["Resource not accessible by personal access token".into()]).unwrap();
        assert_eq!(pr.checks, None);
        assert_eq!(pr.warnings.len(), 1);

        let missing = json!({ "repository": { "pullRequest": null } });
        let e = detail_from("c1", "acme/shop", &missing, vec!["Could not resolve to a PullRequest".into()]).unwrap_err();
        assert!(e.message.contains("Could not resolve"));
    }

    #[test]
    fn places_review_comments_on_sides_and_ranges() {
        let one = LineComment { path: "a.rs", line: 4, body: "x", old_line: None, old_path: None, side: Side::Old, start: None };
        assert_eq!(review_comment(&one), json!({ "path": "a.rs", "line": 4, "side": "LEFT", "body": "x" }));
        let range = LineComment { side: Side::New, line: 9, start: Some((7, Side::Old)), ..one };
        let v = review_comment(&range);
        assert_eq!((v["start_line"].as_u64(), v["start_side"].as_str(), v["side"].as_str()), (Some(7), Some("LEFT"), Some("RIGHT")));
    }

    #[test]
    fn reads_files() {
        let files = files_from(&json!([
            { "filename": "a.rs", "status": "modified", "additions": 1, "deletions": 1, "patch": "@@ -1 +1 @@\n-a\n+b" },
            { "filename": "logo.png", "status": "added", "additions": 0, "deletions": 0 },
            { "filename": "new.rs", "previous_filename": "old.rs", "status": "renamed" }
        ]));
        assert_eq!(files.len(), 3);
        assert_eq!(files[1].patch, None);
        assert_eq!(files[2].previous_path.as_deref(), Some("old.rs"));
    }
}
