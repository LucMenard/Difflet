//! GitHub and GitHub Enterprise: how LeafDiff reads pull requests there.
//!
//! REST serves the lists and the files (with their ETag, so polling costs little against the rate limit), GraphQL the
//! pull request itself (REST doesn't say whether a review thread is resolved) and the checks of the pull requests listed. The same calls work on github.com,
//! `*.ghe.com` and a GitHub Enterprise server; only the addresses differ (see `Connector::api`).

use std::collections::HashMap;

use reqwest::Method;
use serde_json::{Value, json};

use crate::error::{AppError, Result};
use crate::forge::{Api, Kind, Label, Listed, Note, NoteKind, REPOS_AT_ONCE, PrDetail, PrFile, PrState, PrStates, PrSummary, Reviewer, Thread, ThreadComment, User, check_repo, label_color};
use crate::db::Side;
use crate::review::{LineComment, Verdict};

/// Pages of 100 files read at most (GitHub lists 3000 files at most)
const MAX_FILE_PAGES: usize = 30;
/// Pages of 100 pull requests read at most per search: past that the list says it is cut
const MAX_LIST_PAGES: usize = 3;
/// Pull requests whose checks are asked for in one call
const CHECKS_PER_CALL: usize = 40;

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

/// Labels as GitHub gives them: a name, and a colour as six hexadecimal digits
fn labels_of(labels: &Value) -> Vec<Label> {
    labels
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|l| Some(Label { name: l["name"].as_str()?.to_string(), color: l["color"].as_str().and_then(label_color) }))
        .collect()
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
                created_at: item["created_at"].as_str().unwrap_or_default().to_string(),
                labels: labels_of(&item["labels"]),
                // Asked apart (`states`): the search doesn't say
                checks: None,
                conflicts: false,
                head_sha: None,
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

/// A repository's own list of pull requests (`GET /repos/{o}/{r}/pulls`), read into the list's shape
fn pulls(connector: &str, repo: &str, page: &Value) -> Vec<PrSummary> {
    page.as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            Some(PrSummary {
                connector: connector.to_string(),
                // As GitHub writes it, so it is the same pull request in every tab whatever case it was asked in
                repo: p["base"]["repo"]["full_name"].as_str().filter(|name| name.eq_ignore_ascii_case(repo)).unwrap_or(repo).to_string(),
                number: p["number"].as_u64()?,
                title: p["title"].as_str()?.to_string(),
                author: p["user"]["login"].as_str().map(str::to_string),
                updated_at: p["updated_at"].as_str().unwrap_or_default().to_string(),
                draft: p["draft"].as_bool().unwrap_or(false),
                state: p["state"].as_str().unwrap_or("open").to_string(),
                url: p["html_url"].as_str()?.to_string(),
                // This list doesn't count them
                comments: 0,
                created_at: p["created_at"].as_str().unwrap_or_default().to_string(),
                labels: labels_of(&p["labels"]),
                checks: None,
                conflicts: false,
                head_sha: p["head"]["sha"].as_str().map(str::to_string),
            })
        })
        .collect()
}

/// Every open pull request of a repository, latest first. Asked of the repository itself rather than searched for:
/// it is exact, the same on every GitHub Enterprise version, and doesn't count against the search's rate limit.
async fn open_pulls(api: &Api<'_>, repo: &str) -> Result<Listed> {
    let mut found = Listed::default();
    for page in 1..=MAX_LIST_PAGES {
        let batch = match api.get(&format!("/repos/{repo}/pulls?state=open&sort=updated&direction=desc&per_page=100&page={page}")).await {
            Ok(answer) => answer.body,
            Err(e) if page > 1 => {
                found.warnings.push(format!("{repo}'s list stops early: {}", e.message));
                found.cut = true;
                break;
            }
            Err(e) => return Err(e),
        };
        let got = batch.as_array().map_or(0, Vec::len);
        found.items.extend(pulls(&api.connector.id, repo, &batch));
        // This list gives no total: a full last page means there may be more
        found.cut = got == 100;
        if got < 100 {
            break;
        }
    }
    found.total = found.items.len() as u64;
    Ok(found)
}

/// A search, latest first, page after page until it is all read or `MAX_LIST_PAGES` are. A page that fails after the
/// first leaves what was read, said to be cut.
async fn search(api: &Api<'_>, query: &str) -> Result<Listed> {
    let mut found = Listed::default();
    let mut read = 0;
    for page in 1..=MAX_LIST_PAGES {
        let number = page.to_string();
        let url = reqwest::Url::parse_with_params("http://x/search/issues", &[("q", query), ("sort", "updated"), ("order", "desc"), ("per_page", "100"), ("page", number.as_str())])
            .map_err(|e| error(e.to_string()))?;
        let answer = match api.get(&format!("{}?{}", url.path(), url.query().unwrap_or_default())).await {
            Ok(answer) => answer.body,
            Err(e) if page > 1 => {
                found.warnings.push(format!("The list stops early: {}", e.message));
                break;
            }
            Err(e) => return Err(e),
        };
        let got = answer["items"].as_array().map_or(0, Vec::len) as u64;
        read += got;
        found.total = answer["total_count"].as_u64().unwrap_or(0);
        found.items.extend(summaries(&api.connector.id, &api.connector.api(), &answer));
        if got < 100 || read >= found.total {
            break;
        }
    }
    // By what the host sent, not by what was kept of it
    found.cut = read < found.total;
    Ok(found)
}

/// A tab of the list: pull requests found by a GitHub search, latest first. `all`: every open one of `repos`, a few
/// repositories at a time; one that can't be read is named and the others still show.
pub async fn list(api: &Api<'_>, tab: &str, repos: &[String]) -> Result<Listed> {
    if tab != "all" {
        return search(api, tab_query(tab)?).await;
    }
    let mut all = Listed::default();
    let mut failed = 0;
    let mut first_error = None;
    for chunk in repos.chunks(REPOS_AT_ONCE) {
        let results = futures_util::future::join_all(chunk.iter().map(|repo| open_pulls(api, repo))).await;
        for (repo, result) in chunk.iter().zip(results) {
            match result {
                Ok(found) => all.add(found),
                Err(e) => {
                    failed += 1;
                    all.warnings.push(format!("{repo} couldn't be read: {}", e.message));
                    first_error.get_or_insert(e);
                }
            }
        }
    }
    // None could be read: that is the connector's trouble (its token, the network), said as such
    match first_error {
        Some(e) if failed == repos.len() => Err(e),
        _ => Ok(all),
    }
}

/// What is asked of each listed pull request: its checks, and with them what its reviews say and whether it merges
/// cleanly. The same fields as the pane's own query, plus `mergeable`.
const STATE_FIELDS: &str = "mergeable reviewDecision latestReviews(first: 30) { nodes { state } } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } headRefOid";
/// The checks alone: what a server that refuses the fields above is asked instead
const CHECKS_FIELDS: &str = "commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } headRefOid";

/// The query for the state of pull requests, several repositories and pull requests in one call, each under an alias
/// (`r0`, `p412`), and which pull request each alias stands for. Names were checked: letters, digits, `-_.` only.
fn states_query(prs: &[(String, u64)], fields: &str) -> (String, Vec<(String, String, String)>) {
    let mut repos: Vec<&str> = Vec::new();
    for (repo, _) in prs {
        if !repos.contains(&repo.as_str()) {
            repos.push(repo);
        }
    }
    debug_assert!(prs.iter().all(|(repo, _)| check_repo(Kind::Github, repo).is_ok()), "names are inlined in the query");
    let mut query = String::from("query {");
    let mut index = Vec::new();
    for (i, repo) in repos.iter().enumerate() {
        let (owner, name) = repo.split_once('/').unwrap_or_default();
        query.push_str(&format!(" r{i}: repository(owner: \"{owner}\", name: \"{name}\") {{"));
        for (_, number) in prs.iter().filter(|(r, _)| r == repo) {
            query.push_str(&format!(" p{number}: pullRequest(number: {number}) {{ {fields} }}"));
            index.push((format!("r{i}"), format!("p{number}"), format!("{repo}#{number}")));
        }
        query.push_str(" }");
    }
    query.push_str(" }");
    (query, index)
}

/// What the reviews of a pull request add up to, from GitHub's own decision and the latest review of each reviewer
/// (the ones the pane lists): `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, or `NONE` when nobody reviewed and
/// nothing requires it. GitHub's decision can be null in a repository that requires no review, whatever was said: the
/// reviews then decide. None when the answer doesn't have the fields: unknown isn't "no review yet".
fn review_of(pr: &Value) -> Option<String> {
    if pr.get("reviewDecision").is_none() && pr.get("latestReviews").is_none() {
        return None;
    }
    let said = |state: &str| pr["latestReviews"]["nodes"].as_array().into_iter().flatten().any(|review| review["state"] == state);
    let review = match pr["reviewDecision"].as_str() {
        Some("APPROVED") => "APPROVED",
        Some("CHANGES_REQUESTED") => "CHANGES_REQUESTED",
        _ if said("CHANGES_REQUESTED") => "CHANGES_REQUESTED",
        // A review is required and still missing, whoever approved already
        Some(_) => "REVIEW_REQUIRED",
        None if said("APPROVED") => "APPROVED",
        None => "NONE",
    };
    Some(review.to_string())
}

/// The states read back from the answer. `reviews`: the query asked for reviews and conflicts too. A pull request
/// GitHub didn't find (a null under its alias) isn't in the answer.
fn states_from(data: &Value, index: &[(String, String, String)], reviews: bool) -> HashMap<String, PrState> {
    index
        .iter()
        .filter_map(|(r, p, key)| {
            let pr = &data[r][p];
            if !pr.is_object() {
                return None;
            }
            let state = PrState {
                checks: pr["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"].as_str().map(str::to_string),
                review: if reviews { review_of(pr) } else { None },
                mergeable: if reviews { pr["mergeable"].as_str().map(str::to_string) } else { None },
                head_sha: pr["headRefOid"].as_str().map(str::to_string),
            };
            Some((key.clone(), state))
        })
        .collect()
}

/// The state of pull requests, by `repo#number`: checks, reviews and conflicts. A server that refuses the reviews and
/// the conflicts is asked for the checks alone, as before they were asked for, and `reviews` says so.
pub async fn states(api: &Api<'_>, prs: &[(String, u64)]) -> Result<PrStates> {
    let mut all = PrStates { prs: HashMap::new(), reviews: true };
    let mut asked = false;
    for batch in prs.chunks(CHECKS_PER_CALL) {
        let mut found = states_of_batch(api, batch, all.reviews).await;
        if found.is_err() && all.reviews {
            // Refused with the reviews and the conflicts: the checks alone, for this batch and the ones after it
            if let Ok(checks) = states_of_batch(api, batch, false).await {
                all.reviews = false;
                found = Ok(checks);
            }
        }
        match found {
            Ok(found) => all.prs.extend(found),
            // The first call failing is the host refusing them all; a later one leaves what the others gave
            Err(e) if !asked => return Err(e),
            Err(_) => {}
        }
        asked = true;
    }
    Ok(all)
}

async fn states_of_batch(api: &Api<'_>, batch: &[(String, u64)], reviews: bool) -> Result<HashMap<String, PrState>> {
    let (query, index) = states_query(batch, if reviews { STATE_FIELDS } else { CHECKS_FIELDS });
    let (data, errors) = graphql(api, &query, json!({})).await?;
    if data.is_null() {
        let unknown_field = errors.iter().any(|e| e.contains("doesn't exist on type") || e.contains("undefinedField"));
        return Err(error(if unknown_field {
            "This GitHub Enterprise server doesn't give checks to LeafDiff".to_string()
        } else if errors.is_empty() {
            "GitHub didn't give the checks".to_string()
        } else {
            format!("GitHub: {}", errors.join("; "))
        }));
    }
    Ok(states_from(&data, &index, reviews))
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
          id isResolved isOutdated path line originalLine startLine diffSide viewerCanResolve viewerCanUnresolve
          comments(first: 50) { nodes { id author { login } body createdAt url diffHunk } }
        }
      }
      timelineItems(last: 100, itemTypes: [ISSUE_COMMENT, PULL_REQUEST_REVIEW, PULL_REQUEST_COMMIT, MERGED_EVENT, CLOSED_EVENT,
          REOPENED_EVENT, READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, HEAD_REF_FORCE_PUSHED_EVENT, REVIEW_REQUESTED_EVENT]) {
        pageInfo { hasPreviousPage }
        nodes {
          __typename
          ... on IssueComment { id author { login __typename } body createdAt url }
          ... on PullRequestReview { id author { login __typename } body state createdAt submittedAt url }
          ... on PullRequestCommit { id url commit { abbreviatedOid messageHeadline committedDate author { name user { login } } } }
          ... on MergedEvent { id actor { login __typename } createdAt }
          ... on ClosedEvent { id actor { login __typename } createdAt }
          ... on ReopenedEvent { id actor { login __typename } createdAt }
          ... on ReadyForReviewEvent { id actor { login __typename } createdAt }
          ... on ConvertToDraftEvent { id actor { login __typename } createdAt }
          ... on HeadRefForcePushedEvent { id actor { login __typename } createdAt }
          ... on ReviewRequestedEvent { id actor { login __typename } createdAt requestedReviewer { ... on User { login } ... on Team { name } } }
        }
      }
    }
  }
}"#;

/// The query as it was before the Conversation, with the pull request's comments for it: for a GitHub Enterprise server
/// that doesn't know the timeline's newer types or who may resolve a thread
const PR_QUERY_MIDDLE: &str = r#"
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
          id isResolved isOutdated path line originalLine startLine diffSide
          comments(first: 50) { nodes { id author { login } body createdAt url diffHunk } }
        }
      }
      comments(last: 100) { nodes { id author { login } body createdAt url } }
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
      comments(last: 100) { nodes { id author { login } body createdAt url } }
    }
  }
}"#;

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

fn detail_from(connector: &str, repo: &str, data: &Value, mut warnings: Vec<String>) -> Result<PrDetail> {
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
            original_line: t["originalLine"].as_u64(),
            start_line: t["startLine"].as_u64(),
            resolved: t["isResolved"].as_bool().unwrap_or(false),
            // Not said by an older server: the host decides when you try
            can_resolve: if t["isResolved"].as_bool().unwrap_or(false) { &t["viewerCanUnresolve"] } else { &t["viewerCanResolve"] }.as_bool().unwrap_or(true),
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
        // A fork unless the host says it isn't: Fix pushes to the branch only in the repository itself
        cross_repository: pr["isCrossRepository"].as_bool().unwrap_or(true),
        additions: pr["additions"].as_u64().unwrap_or_default(),
        deletions: pr["deletions"].as_u64().unwrap_or_default(),
        changed_files: pr["changedFiles"].as_u64().unwrap_or_default(),
        created_at: text(&pr["createdAt"]),
        updated_at: text(&pr["updatedAt"]),
        review_decision: pr["reviewDecision"].as_str().map(str::to_string),
        reviewers,
        checks: pr["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"].as_str().map(str::to_string),
        threads,
        conversation: conversation_of(pr),
        warnings: {
            if pr["timelineItems"]["pageInfo"]["hasPreviousPage"].as_bool() == Some(true) {
                warnings.push("The conversation shows its last 100 entries: the browser has the rest".into());
            }
            warnings
        },
    })
}

/// Who did it, and whether it is an app or a bot
fn who(actor: &Value) -> (Option<String>, bool) {
    (actor["login"].as_str().map(str::to_string), actor["__typename"] == "Bot" || actor["login"].as_str().is_some_and(|l| l.ends_with("[bot]")))
}

/// The pull request's conversation: its comments, the reviews sent, and what was done, oldest first. Commits pushed one
/// after another by the same person are one entry. Without the timeline (an older server), its comments alone.
fn conversation_of(pr: &Value) -> Vec<Note> {
    let Some(items) = pr["timelineItems"]["nodes"].as_array() else {
        return pr["comments"]["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|c| Note {
                id: text(&c["id"]),
                kind: NoteKind::Comment,
                author: c["author"]["login"].as_str().map(str::to_string),
                bot: false,
                body: text(&c["body"]),
                state: None,
                created_at: text(&c["createdAt"]),
                url: c["url"].as_str().map(str::to_string),
            })
            .collect();
    };
    let mut notes: Vec<Note> = Vec::new();
    // Consecutive commits by one person, counted into the last entry
    let mut commits = 0;
    // A commit is dated when it was made, which a rebase can put long before it was pushed: never before what the
    // timeline shows ahead of it, so that sorting by time keeps the host's order
    let at_least = |notes: &Vec<Note>, date: String| match notes.last() {
        Some(prev) if prev.created_at > date => prev.created_at.clone(),
        _ => date,
    };
    for item in items {
        let event = |body: String| {
            let (author, bot) = who(&item["actor"]);
            Note { id: text(&item["id"]), kind: NoteKind::Event, author, bot, body, state: None, created_at: text(&item["createdAt"]), url: None }
        };
        let note = match item["__typename"].as_str().unwrap_or_default() {
            "IssueComment" => {
                let (author, bot) = who(&item["author"]);
                Note { id: text(&item["id"]), kind: NoteKind::Comment, author, bot, body: text(&item["body"]), state: None, created_at: text(&item["createdAt"]), url: item["url"].as_str().map(str::to_string) }
            }
            "PullRequestReview" => {
                let state = text(&item["state"]);
                // Your review not sent yet; and a review of comments on lines only, which the threads show
                if state == "PENDING" || (state == "COMMENTED" && text(&item["body"]).trim().is_empty()) {
                    continue;
                }
                let (author, bot) = who(&item["author"]);
                Note {
                    id: text(&item["id"]),
                    kind: NoteKind::Review,
                    author,
                    bot,
                    body: text(&item["body"]),
                    state: Some(state),
                    created_at: item["submittedAt"].as_str().map(str::to_string).unwrap_or_else(|| text(&item["createdAt"])),
                    url: item["url"].as_str().map(str::to_string),
                }
            }
            "PullRequestCommit" => {
                let commit = &item["commit"];
                let author = commit["author"]["user"]["login"].as_str().or(commit["author"]["name"].as_str()).map(str::to_string);
                if let Some(last) = notes.last_mut()
                    && commits > 0
                    && last.author == author
                {
                    commits += 1;
                    last.body = format!("added {commits} commits");
                    last.created_at = text(&commit["committedDate"]).max(last.created_at.clone());
                    continue;
                }
                commits = 1;
                notes.push(Note {
                    id: text(&item["id"]),
                    kind: NoteKind::Event,
                    author,
                    bot: false,
                    body: format!("added a commit: {}", text(&commit["messageHeadline"])),
                    state: None,
                    created_at: at_least(&notes, text(&commit["committedDate"])),
                    url: item["url"].as_str().map(str::to_string),
                });
                continue;
            }
            "MergedEvent" => event("merged this".into()),
            "ClosedEvent" => event("closed this".into()),
            "ReopenedEvent" => event("reopened this".into()),
            "ReadyForReviewEvent" => event("marked this ready for review".into()),
            "ConvertToDraftEvent" => event("marked this as a draft".into()),
            "HeadRefForcePushedEvent" => event("force-pushed the branch".into()),
            "ReviewRequestedEvent" => {
                let asked = &item["requestedReviewer"];
                match asked["login"].as_str().or(asked["name"].as_str()) {
                    Some(name) => event(format!("asked {name} for a review")),
                    None => event("asked for a review".into()),
                }
            }
            _ => continue,
        };
        commits = 0;
        notes.push(note);
    }
    notes
}

/// A GraphQL query: its `data`, and the errors GitHub gave next to it (a field the token may not read comes back as
/// null with an error, the rest of the answer being fine).
pub(crate) async fn graphql(api: &Api<'_>, query: &str, variables: Value) -> Result<(Value, Vec<String>)> {
    let body = json!({ "query": query, "variables": variables });
    let value = api.send(Method::POST, &api.connector.graphql(), Some(&body)).await?.body;
    let errors = value["errors"].as_array().map(|list| list.iter().filter_map(|e| e["message"].as_str().map(str::to_string)).collect()).unwrap_or_default();
    Ok((value["data"].clone(), errors))
}

/// The pull request: what it is, its reviewers, its checks and its review threads.
pub async fn detail(api: &Api<'_>, repo: &str, number: u64) -> Result<PrDetail> {
    let (owner, name) = repo.split_once('/').unwrap_or_default();
    let vars = json!({ "owner": owner, "name": name, "number": number });
    let unknown = |data: &Value, errors: &[String]| {
        data.is_null()
            && !api.connector.is_github_com()
            && errors.iter().any(|e| e.contains("doesn't exist on type") || e.contains("undefinedField") || e.contains("has an invalid value") || e.contains("No such type"))
    };
    let (data, errors) = graphql(api, PR_QUERY, vars.clone()).await?;
    if !unknown(&data, &errors) {
        return detail_from(&api.connector.id, repo, &data, errors);
    }
    // An older server refuses the whole query over a field it doesn't know: ask again without the newer ones, step by step
    let (data, errors) = graphql(api, PR_QUERY_MIDDLE, vars.clone()).await?;
    if !unknown(&data, &errors) {
        return detail_from(&api.connector.id, repo, &data, errors);
    }
    let (data, mut more) = graphql(api, PR_QUERY_PLAIN, vars).await?;
    more.push("This GitHub Enterprise server doesn't give reviewers or checks to LeafDiff".into());
    detail_from(&api.connector.id, repo, &data, more)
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

/// A comment on a whole file, as GitHub takes it: on its own, not part of a review
fn file_comment(head_sha: &str, c: &crate::review::FileComment<'_>) -> Value {
    json!({ "body": c.body, "commit_id": head_sha, "path": c.path, "subject_type": "file" })
}

/// Posts a comment on a whole file of the pull request, at the head commit reviewed
pub async fn comment_on_file(api: &Api<'_>, repo: &str, number: u64, head_sha: &str, c: &crate::review::FileComment<'_>) -> Result<()> {
    let url = format!("{}/repos/{repo}/pulls/{number}/comments", api.connector.api());
    api.send(Method::POST, &url, Some(&file_comment(head_sha, c))).await.map(drop)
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

/// The review in `reviews` (GitHub's list) that is this one: by `login`, on `head_sha`, with this verdict and this
/// text. Its link, or an empty string when GitHub gives none.
pub fn matching_review(reviews: &Value, login: &str, head_sha: &str, verdict: Verdict, text: &str) -> Option<String> {
    let state = match verdict {
        Verdict::Comment => "COMMENTED",
        Verdict::RequestChanges => "CHANGES_REQUESTED",
        Verdict::Approve => "APPROVED",
    };
    // GitHub may give the text back with other line endings
    let norm = |s: &str| s.replace("\r\n", "\n").trim().to_string();
    let text = norm(text);
    reviews.as_array()?.iter().rev().find_map(|r| {
        let same = r["user"]["login"].as_str().is_some_and(|l| l.eq_ignore_ascii_case(login))
            && r["commit_id"].as_str() == Some(head_sha)
            && r["state"].as_str() == Some(state)
            && norm(r["body"].as_str().unwrap_or_default()) == text;
        same.then(|| r["html_url"].as_str().unwrap_or_default().to_string())
    })
}

/// Whether a review like this one is on the pull request already: after a send whose answer was lost, it may be.
/// Read fresh, never from the cache; the newest reviews are on the last pages.
pub async fn find_review(api: &Api<'_>, repo: &str, number: u64, head_sha: &str, verdict: Verdict, text: &str) -> Result<Option<String>> {
    const MAX_PAGES: u32 = 10;
    let mut found = None;
    for page in 1..=MAX_PAGES {
        let batch = api.get_fresh(&format!("/repos/{repo}/pulls/{number}/reviews?per_page=100&page={page}")).await?.body;
        if let Some(url) = matching_review(&batch, &api.connector.login, head_sha, verdict, text) {
            found = Some(url);
        }
        if batch.as_array().is_none_or(|b| b.len() < 100) {
            break;
        }
    }
    Ok(found)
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

/// A comment on the pull request as a whole (an issue comment, to GitHub): it doesn't wait for a review
pub async fn comment(api: &Api<'_>, repo: &str, number: u64, body: &str) -> Result<()> {
    let url = format!("{}/repos/{repo}/issues/{number}/comments", api.connector.api());
    api.send(Method::POST, &url, Some(&json!({ "body": body }))).await.map(drop)
}

/// Resolves a review thread, or opens it again
pub async fn resolve(api: &Api<'_>, thread: &str, resolved: bool) -> Result<()> {
    let field = if resolved { "resolveReviewThread" } else { "unresolveReviewThread" };
    let query = format!("mutation($thread: ID!) {{ {field}(input: {{ threadId: $thread }}) {{ thread {{ isResolved }} }} }}");
    let (data, errors) = graphql(api, &query, json!({ "thread": thread })).await?;
    if data[field]["thread"]["isResolved"].as_bool() != Some(resolved) {
        return Err(error(if errors.is_empty() { "GitHub didn't change the thread".to_string() } else { format!("GitHub: {}", errors.join("; ")) }));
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
    fn finds_a_review_sent_already_only_when_everything_matches() {
        let sha = "a".repeat(40);
        let reviews = json!([
            { "user": { "login": "Luc" }, "commit_id": sha, "state": "COMMENTED", "body": "Older", "html_url": "u1" },
            { "user": { "login": "ana" }, "commit_id": sha, "state": "APPROVED", "body": "Looks good", "html_url": "u2" },
            { "user": { "login": "luc" }, "commit_id": sha, "state": "APPROVED", "body": "Looks good\r\n", "html_url": "u3" },
            { "user": { "login": "luc" }, "commit_id": "b".repeat(40), "state": "APPROVED", "body": "Elsewhere", "html_url": "u4" },
        ]);
        // By login whatever its case, with the text's line endings as GitHub gives them
        assert_eq!(matching_review(&reviews, "luc", &sha, Verdict::Approve, "Looks good").as_deref(), Some("u3"));
        assert_eq!(matching_review(&reviews, "luc", &sha, Verdict::Comment, "Older").as_deref(), Some("u1"));
        // Another verdict, text, commit or person is another review
        assert_eq!(matching_review(&reviews, "luc", &sha, Verdict::RequestChanges, "Looks good"), None);
        assert_eq!(matching_review(&reviews, "luc", &sha, Verdict::Approve, "Looks fine"), None);
        assert_eq!(matching_review(&reviews, "luc", &sha, Verdict::Approve, "Elsewhere"), None);
        assert_eq!(matching_review(&reviews, "bo", &sha, Verdict::Approve, "Looks good"), None);
        assert_eq!(matching_review(&json!({ "message": "Not Found" }), "luc", &sha, Verdict::Approve, ""), None);
    }

    #[test]
    fn reads_a_search_into_the_list() {
        let search = json!({ "items": [
            { "repository_url": "https://git.acme.net/api/v3/repos/acme/shop", "number": 412, "title": "Pin the image digest",
              "user": { "login": "ana" }, "updated_at": "2026-11-30T10:00:00Z", "created_at": "2026-11-29T08:00:00Z", "draft": false, "state": "open",
              "labels": [ { "name": "bug", "color": "D73A4A" }, { "name": "odd", "color": "red;x" }, { "color": "ffffff" } ],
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
        assert_eq!(list[0].created_at, "2026-11-29T08:00:00Z");
        assert_eq!(list[0].labels, vec![Label { name: "bug".into(), color: Some("#d73a4a".into()) }, Label { name: "odd".into(), color: None }]);
        assert!(list[1].labels.is_empty());
        assert!(tab_query("review").unwrap().contains("review-requested:@me"));
        assert!(tab_query("everything").is_err());
    }

    #[test]
    fn reads_a_repositorys_open_pull_requests() {
        let page = json!([
            { "number": 409, "title": "Add a readiness probe", "user": { "login": "bo" }, "state": "open", "draft": true,
              "created_at": "2026-11-20T08:00:00Z", "updated_at": "2026-11-30T09:00:00Z",
              "html_url": "https://git.acme.net/acme/shop/pull/409", "labels": [ { "name": "helm", "color": "0e8a16" } ],
              "base": { "repo": { "full_name": "acme/shop" } } },
            { "title": "No number" }
        ]);
        // Asked in another case: named as GitHub names it
        let list = pulls("c1", "Acme/Shop", &page);
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].repo.as_str(), list[0].number, list[0].draft, list[0].state.as_str()), ("acme/shop", 409, true, "open"));
        assert_eq!(list[0].labels, vec![Label { name: "helm".into(), color: Some("#0e8a16".into()) }]);
        assert_eq!(list[0].created_at, "2026-11-20T08:00:00Z");
    }

    #[test]
    fn asks_for_checks_under_aliases_and_reads_them_back() {
        let prs = vec![("acme/shop".to_string(), 412), ("acme/infra".into(), 9), ("acme/shop".into(), 7)];
        let (query, index) = states_query(&prs, CHECKS_FIELDS);
        assert!(query.contains(r#"r0: repository(owner: "acme", name: "shop") { p412: pullRequest(number: 412) { commits(last: 1)"#), "{query}");
        assert!(!query.contains("mergeable") && !query.contains("review"));
        assert!(query.contains("p7: pullRequest(number: 7)") && query.contains(r#"r1: repository(owner: "acme", name: "infra")"#));
        assert_eq!(index.len(), 3);
        let rollup = |state: &str| json!({ "commits": { "nodes": [ { "commit": { "statusCheckRollup": { "state": state } } } ] } });
        let data = json!({
            "r0": { "p412": rollup("FAILURE"), "p7": { "commits": { "nodes": [ { "commit": { "statusCheckRollup": null } } ] } } },
            "r1": { "p9": rollup("SUCCESS") }
        });
        let checks = states_from(&data, &index, false);
        // One without checks is in the answer too, saying so
        assert_eq!(checks.len(), 3);
        assert_eq!((checks["acme/shop#412"].checks.as_deref(), checks["acme/infra#9"].checks.as_deref(), checks["acme/shop#7"].checks.as_deref()), (Some("FAILURE"), Some("SUCCESS"), None));
        // Asked for the checks alone, nothing is said of reviews or conflicts: unknown, not "no review yet"
        assert!(checks.values().all(|s| s.review.is_none() && s.mergeable.is_none()));
    }

    #[test]
    fn reads_reviews_and_conflicts_with_the_checks() {
        let prs = vec![("acme/shop".to_string(), 1), ("acme/shop".into(), 2), ("acme/shop".into(), 3)];
        let (query, index) = states_query(&prs, STATE_FIELDS);
        assert!(query.contains("p1: pullRequest(number: 1) { mergeable reviewDecision latestReviews(first: 30) { nodes { state } } commits(last: 1)"), "{query}");
        let data = json!({ "r0": {
            "p1": { "mergeable": "CONFLICTING", "reviewDecision": "APPROVED", "latestReviews": { "nodes": [ { "state": "APPROVED" } ] },
                    "commits": { "nodes": [ { "commit": { "statusCheckRollup": { "state": "SUCCESS" } } } ] } },
            "p2": { "mergeable": "UNKNOWN", "reviewDecision": null, "latestReviews": { "nodes": [] }, "commits": { "nodes": [ { "commit": { "statusCheckRollup": null } } ] } },
            // One GitHub didn't find (deleted, or not this token's to read)
            "p3": null
        } });
        let states = states_from(&data, &index, true);
        assert_eq!(states.len(), 2);
        assert_eq!(states["acme/shop#1"], PrState { checks: Some("SUCCESS".into()), review: Some("APPROVED".into()), mergeable: Some("CONFLICTING".into()), head_sha: None });
        assert_eq!(states["acme/shop#2"], PrState { checks: None, review: Some("NONE".into()), mergeable: Some("UNKNOWN".into()), head_sha: None });
    }

    #[test]
    fn adds_reviews_up_as_the_host_decides_or_as_the_reviewers_said() {
        let pr = |decision: Value, reviews: &[&str]| json!({ "reviewDecision": decision, "latestReviews": { "nodes": reviews.iter().map(|s| json!({ "state": s })).collect::<Vec<_>>() } });
        let review = |decision: Value, reviews: &[&str]| review_of(&pr(decision, reviews));
        // GitHub's decision, where reviews are required
        assert_eq!(review(json!("APPROVED"), &["APPROVED"]).as_deref(), Some("APPROVED"));
        assert_eq!(review(json!("CHANGES_REQUESTED"), &["APPROVED", "CHANGES_REQUESTED"]).as_deref(), Some("CHANGES_REQUESTED"));
        // One approval where more are required isn't approved yet
        assert_eq!(review(json!("REVIEW_REQUIRED"), &["APPROVED"]).as_deref(), Some("REVIEW_REQUIRED"));
        assert_eq!(review(json!("REVIEW_REQUIRED"), &[]).as_deref(), Some("REVIEW_REQUIRED"));
        // No decision (no review required): the reviewers' latest reviews decide, a change request first
        assert_eq!(review(Value::Null, &["APPROVED"]).as_deref(), Some("APPROVED"));
        assert_eq!(review(Value::Null, &["APPROVED", "CHANGES_REQUESTED"]).as_deref(), Some("CHANGES_REQUESTED"));
        // Comments and dismissed reviews say nothing either way
        assert_eq!(review(Value::Null, &["COMMENTED", "DISMISSED"]).as_deref(), Some("NONE"));
        assert_eq!(review(Value::Null, &[]).as_deref(), Some("NONE"));
        // Nothing asked or nothing found: unknown
        assert_eq!(review_of(&json!({ "commits": { "nodes": [] } })), None);
        assert_eq!(review_of(&Value::Null), None);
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
                "id": "T1", "isResolved": false, "isOutdated": false, "path": "values.yaml", "line": 12, "originalLine": 11, "startLine": null, "diffSide": "LEFT",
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
        assert_eq!((pr.threads[0].line, pr.threads[0].side, pr.threads[0].original_line), (Some(12), Side::Old, Some(11)));
        assert_eq!(pr.threads[0].diff_hunk.as_deref(), Some("@@ -10,3 +10,3 @@"));
        // Not said: the host decides
        assert!(pr.threads[0].can_resolve);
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
    fn reads_the_conversation_from_the_timeline() {
        let commit = |id: &str, login: &str, headline: &str, date: &str| json!({ "__typename": "PullRequestCommit", "id": id, "url": "u",
            "commit": { "messageHeadline": headline, "committedDate": date, "author": { "name": "Ana", "user": { "login": login } } } });
        let pr = json!({ "timelineItems": { "nodes": [
            commit("K1", "ana", "Pin it", "t1"),
            commit("K2", "ana", "Fix tests", "t2"),
            { "__typename": "IssueComment", "id": "I1", "author": { "login": "ci-helper[bot]", "__typename": "Bot" }, "body": "Deployed", "createdAt": "t3", "url": "https://x" },
            { "__typename": "PullRequestReview", "id": "R0", "author": { "login": "luc" }, "body": "", "state": "COMMENTED", "createdAt": "t4", "submittedAt": "t4" },
            { "__typename": "PullRequestReview", "id": "R1", "author": { "login": "bo" }, "body": "", "state": "APPROVED", "createdAt": "t5", "submittedAt": "t6" },
            { "__typename": "PullRequestReview", "id": "R2", "author": { "login": "luc" }, "body": "", "state": "PENDING", "createdAt": "t7" },
            commit("K3", "ana", "Last", "t8"),
            { "__typename": "ReviewRequestedEvent", "id": "E1", "actor": { "login": "ana" }, "createdAt": "t9", "requestedReviewer": { "name": "platform" } },
            { "__typename": "MergedEvent", "id": "E2", "actor": { "login": "bo" }, "createdAt": "t9" },
            commit("K4", "bo", "Rebased", "t0")
        ] } });
        let notes = conversation_of(&pr);
        let seen: Vec<(&str, &str)> = notes.iter().map(|n| (n.id.as_str(), n.body.as_str())).collect();
        assert_eq!(seen, vec![
            ("K1", "added 2 commits"),
            ("I1", "Deployed"),
            ("R1", ""),
            ("K3", "added a commit: Last"),
            ("E1", "asked platform for a review"),
            ("E2", "merged this"),
            ("K4", "added a commit: Rebased"),
        ]);
        // Made before, pushed after: it stays after
        assert_eq!(notes[6].created_at, "t9");
        assert_eq!(notes[0].created_at, "t2");
        assert!(notes[1].bot && notes[1].kind == NoteKind::Comment);
        assert_eq!((notes[2].kind, notes[2].state.as_deref(), notes[2].created_at.as_str()), (NoteKind::Review, Some("APPROVED"), "t6"));

        // An older server: the comments alone
        let plain = json!({ "comments": { "nodes": [ { "id": "I9", "author": { "login": "bo" }, "body": "Hi", "createdAt": "t", "url": "https://x" } ] } });
        assert_eq!(conversation_of(&plain)[0].body, "Hi");
    }

    #[test]
    fn places_review_comments_on_sides_and_ranges() {
        let one = LineComment { path: "a.rs", line: 4, body: "x", old_line: None, old_path: None, side: Side::Old, start: None };
        assert_eq!(review_comment(&one), json!({ "path": "a.rs", "line": 4, "side": "LEFT", "body": "x" }));
        let file = crate::review::FileComment { path: "a.rs", old_path: None, body: "y" };
        assert_eq!(file_comment("abc", &file), json!({ "body": "y", "commit_id": "abc", "path": "a.rs", "subject_type": "file" }));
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
