//! Your review: the comments you draft on a pull request, kept here until you send them all at once with Comment,
//! Request changes or Approve; and what goes at once: replies to review threads, resolving them, and comments on the
//! pull request as a whole. These are the only writes LeafDiff makes to a host, and only when you click.
//!
//! On GitHub (and Enterprise) a review is one call that holds every comment on a line: all go, or none. Comments on a
//! whole file can't be part of it: each is posted after it, on its own. GitLab has no such call: each draft becomes a
//! discussion on its line or its file, then the approval if you approve, then the review's text as a note. A draft is
//! removed here as soon as it is posted, and what was sent is said even when a later step fails, so sending again
//! never repeats it.

use std::collections::HashSet;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::db::{Db, Draft, Side, pr_key};
use crate::error::{AppError, Result};
use crate::forge::{Api, Cache, Connector, Kind, connector_for, token_of};

/// GitHub's limit on a comment's text
const MAX_BODY: usize = 65_000;

/// The pull requests whose review is being sent: a second send waits for the first to end
#[derive(Default)]
pub struct Sending(Mutex<HashSet<String>>);

struct SendingGuard<'a> {
    sending: &'a Sending,
    key: String,
}

impl Sending {
    fn start(&self, key: &str) -> Result<SendingGuard<'_>> {
        let mut set = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !set.insert(key.to_string()) {
            return Err(AppError::new("busy", "This review is being sent already"));
        }
        Ok(SendingGuard { sending: self, key: key.to_string() })
    }
}

impl Drop for SendingGuard<'_> {
    fn drop(&mut self) {
        self.sending.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.key);
    }
}

fn check_body(body: &str, what: &str) -> Result<String> {
    let body = body.trim();
    if body.is_empty() {
        return Err(AppError::invalid(format!("The {what} is empty")));
    }
    if body.chars().count() > MAX_BODY {
        return Err(AppError::invalid(format!("The {what} is longer than {MAX_BODY} characters")));
    }
    Ok(body.to_string())
}

fn check_path(path: &str) -> Result<()> {
    if path.is_empty() || path.len() > 1000 || path.chars().any(char::is_control) || path.starts_with('/') || path.split('/').any(|p| p == "..") {
        return Err(AppError::invalid("Invalid file path"));
    }
    Ok(())
}

pub fn check_sha(sha: &str) -> Result<()> {
    if sha.len() == 40 && sha.chars().all(|c| c.is_ascii_hexdigit()) { Ok(()) } else { Err(AppError::invalid("Invalid head commit")) }
}

/// A draft comment on a whole file, in the pull request's version
pub struct FileComment<'a> {
    pub path: &'a str,
    /// The file's base path, when it was renamed
    pub old_path: Option<&'a str>,
    pub body: &'a str,
}

/// The drafts to send, by where they go: on a line, on a whole file, or in the review's text (on nothing, or on a
/// place the diff doesn't show any more)
fn sort_drafts<'a>(drafts: &'a [Draft], outside: &[i64]) -> (Vec<&'a Draft>, Vec<&'a Draft>, Vec<&'a Draft>) {
    let (mut on_lines, mut on_files, mut loose) = (Vec::new(), Vec::new(), Vec::new());
    for d in drafts {
        match (&d.path, d.line) {
            _ if outside.contains(&d.id) => loose.push(d),
            (Some(_), Some(_)) => on_lines.push(d),
            (Some(_), None) => on_files.push(d),
            _ => loose.push(d),
        }
    }
    (on_lines, on_files, loose)
}

/// A draft comment where the host takes it: a file's line, in the pull request's version
pub struct LineComment<'a> {
    pub path: &'a str,
    pub line: u64,
    pub body: &'a str,
    /// The line in the base version, for an unchanged line (GitLab places those by both numbers)
    pub old_line: Option<u64>,
    /// The file's base path, when it was renamed
    pub old_path: Option<&'a str>,
    /// `line` counts in the base version (a removed line)
    pub side: Side,
    /// The first line of a range, and its side
    pub start: Option<(u64, Side)>,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    Comment,
    RequestChanges,
    Approve,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Sent {
    /// How many comments went on lines
    pub comments: usize,
    /// Whether the review's text went (so it is not sent again)
    pub text_sent: bool,
    /// Whether the verdict went (on GitLab, the approval)
    pub verdict_sent: bool,
    /// The review's link, when the host gives one
    pub url: Option<String>,
    /// What failed after a part was sent; the rest is still to send
    pub failed: Option<String>,
}

#[tauri::command]
pub fn drafts_list(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64) -> Result<Vec<Draft>> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    db.drafts(&pr_key(&connector, &repo, number))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewDraft {
    path: Option<String>,
    line: Option<u64>,
    body: String,
    finding: Option<String>,
    #[serde(default)]
    old_line: Option<u64>,
    #[serde(default)]
    old_path: Option<String>,
    #[serde(default)]
    side: Side,
    #[serde(default)]
    start_line: Option<u64>,
    #[serde(default)]
    start_side: Option<Side>,
}

#[tauri::command]
pub fn draft_add(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64, draft: NewDraft) -> Result<Draft> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    let body = check_body(&draft.body, "comment")?;
    match (&draft.path, draft.line) {
        (Some(path), Some(line)) if line > 0 => check_path(path)?,
        // On the whole file
        (Some(path), None) => check_path(path)?,
        (None, None) => {}
        _ => return Err(AppError::invalid("A comment is on a file's line, on a file, or on none")),
    }
    if let Some(old) = &draft.old_path {
        check_path(old)?;
    }
    let key = pr_key(&connector, &repo, number);
    if let Some(f) = &draft.finding {
        crate::db::check_item(f)?;
        // Posted twice (a double click): the one draft
        if let Some(existing) = db.draft_of_finding(&key, f)? {
            return Ok(existing);
        }
    }
    let mut made = Draft {
        id: 0,
        path: draft.path,
        line: draft.line,
        body,
        finding: draft.finding,
        old_line: draft.old_line.filter(|l| *l > 0),
        old_path: draft.old_path,
        side: draft.side,
        // A range starts above its end, on the same side: hosts refuse or misplace any other
        start_line: draft
            .start_line
            .filter(|start| *start > 0 && draft.start_side.unwrap_or(draft.side) == draft.side && draft.line.is_some_and(|line| *start < line)),
        start_side: None,
    };
    made.start_side = made.start_line.map(|_| made.side);
    if made.line.is_none() {
        made.side = Side::New;
        made.start_line = None;
        made.start_side = None;
    }
    made.id = db.add_draft(&key, &made)?;
    Ok(made)
}

#[tauri::command]
pub fn draft_update(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64, id: i64, body: String) -> Result<()> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    let body = check_body(&body, "comment")?;
    if !db.set_draft(&pr_key(&connector, &repo, number), id, &body)? {
        return Err(AppError::new("notFound", "This draft was sent or removed"));
    }
    Ok(())
}

#[tauri::command]
pub fn draft_remove(db: tauri::State<'_, Db>, connector: String, repo: String, number: u64, id: i64) -> Result<()> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    db.remove_draft(&pr_key(&connector, &repo, number), id)
}

/// The review's text: what you wrote, then the drafts that can't go on a line (none, or a line no longer in the diff)
fn review_text(body: &str, loose: &[&Draft]) -> String {
    let mut parts: Vec<String> = Vec::new();
    if !body.trim().is_empty() {
        parts.push(body.trim().to_string());
    }
    for d in loose {
        parts.push(match (&d.path, d.line) {
            (Some(path), Some(line)) => match d.start_line {
                Some(start) => format!("**{path}:{start}–{line}**\n\n{}", d.body),
                None => format!("**{path}:{line}**\n\n{}", d.body),
            },
            (Some(path), None) => format!("**{path}**\n\n{}", d.body),
            _ => d.body.clone(),
        });
    }
    parts.join("\n\n---\n\n")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Submit {
    head_sha: String,
    verdict: Verdict,
    body: String,
    /// The drafts whose line or file the diff doesn't show any more: they go in the review's text
    #[serde(default)]
    outside: Vec<i64>,
    /// The drafts to send, the others staying drafts; all of them when not given
    #[serde(default)]
    only: Option<Vec<i64>>,
}

/// Sends your review: its text, every draft, and the verdict.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // a Tauri command takes its arguments one by one
pub async fn review_submit(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    sending: tauri::State<'_, Sending>,
    connector: String,
    repo: String,
    number: u64,
    review: Submit,
) -> Result<Sent> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    check_sha(&review.head_sha)?;
    let key = pr_key(&connector, &repo, number);
    let _one_at_a_time = sending.start(&key)?;
    let mut drafts = db.drafts(&key)?;
    if let Some(only) = &review.only {
        drafts.retain(|d| only.contains(&d.id));
    }
    let (on_lines, on_files, loose) = sort_drafts(&drafts, &review.outside);
    let text = review_text(&review.body, &loose);
    if review.verdict != Verdict::Approve && text.is_empty() && on_lines.is_empty() && on_files.is_empty() {
        return Err(AppError::invalid("Write something, or draft a comment, before sending"));
    }
    if review.verdict == Verdict::RequestChanges && text.is_empty() {
        return Err(AppError::invalid("Say what should change in the review's text"));
    }
    if text.chars().count() > MAX_BODY {
        return Err(AppError::invalid(format!("The review's text is longer than {MAX_BODY} characters")));
    }
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    let comments: Vec<(i64, LineComment)> = on_lines
        .iter()
        .map(|d| {
            (
                d.id,
                LineComment {
                    path: d.path.as_deref().unwrap_or_default(),
                    line: d.line.unwrap_or_default(),
                    body: &d.body,
                    old_line: d.old_line,
                    old_path: d.old_path.as_deref(),
                    side: d.side,
                    start: d.start_line.map(|l| (l, d.start_side.unwrap_or(d.side))),
                },
            )
        })
        .collect();
    let files: Vec<(i64, FileComment)> = on_files
        .iter()
        .map(|d| (d.id, FileComment { path: d.path.as_deref().unwrap_or_default(), old_path: d.old_path.as_deref(), body: &d.body }))
        .collect();
    match connector.kind {
        Kind::Github => {
            let lines: Vec<&LineComment> = comments.iter().map(|(_, c)| c).collect();
            // Comments on files alone, with nothing else to say: no review, which GitHub would refuse empty
            let reviewed = review.verdict != Verdict::Comment || !text.is_empty() || !lines.is_empty();
            let mut sent = Sent { comments: 0, text_sent: true, verdict_sent: true, url: None, failed: None };
            if reviewed {
                sent.url = crate::github::submit(&api, &repo, number, &review.head_sha, review.verdict, &text, &lines).await.map_err(|mut e| {
                    if e.kind == "network" {
                        // The review may have reached GitHub before the answer was lost: sending again could make two
                        e.message = format!("{} The review may have been sent anyway: look at the pull request before sending again.", e.message);
                    }
                    e
                })?;
                // Sent: its drafts go, and a failure to remove them must not make it look unsent
                let ids: Vec<i64> = on_lines.iter().chain(&loose).map(|d| d.id).collect();
                if let Err(e) = db.remove_drafts(&key, &ids) {
                    log::warn!("The review was sent, but its drafts stayed: {}", e.message);
                }
                sent.comments = lines.len();
                crate::status::published(&db, &key, &review.head_sha);
            }
            for (id, file) in &files {
                if let Err(e) = crate::github::comment_on_file(&api, &repo, number, &review.head_sha, file).await {
                    if !reviewed && sent.comments == 0 {
                        return Err(e);
                    }
                    sent.failed = Some(format!("The comment on {} wasn't posted (it and the next ones are still drafts): {}", file.path, e.message));
                    return Ok(sent);
                }
                if let Err(e) = db.remove_draft(&key, *id) {
                    log::warn!("A comment was posted, but its draft stayed: {}", e.message);
                }
                sent.comments += 1;
            }
            if !reviewed {
                crate::status::published(&db, &key, &review.head_sha);
            }
            Ok(sent)
        }
        Kind::Gitlab => submit_gitlab(&api, &db, &key, &repo, number, &review, &text, &comments, &files, &loose).await,
    }
}

/// GitLab, one call at a time: each draft removed once posted, then the approval, then the text. A failure after the
/// first post is reported with what went, not as an error, so the interface doesn't send it again.
#[allow(clippy::too_many_arguments)]
async fn submit_gitlab(
    api: &Api<'_>,
    db: &Db,
    key: &str,
    repo: &str,
    number: u64,
    review: &Submit,
    text: &str,
    comments: &[(i64, LineComment<'_>)],
    files: &[(i64, FileComment<'_>)],
    loose: &[&Draft],
) -> Result<Sent> {
    if review.verdict == Verdict::RequestChanges {
        return Err(AppError::invalid("GitLab has no Request changes here: send it as Comment"));
    }
    let refs = crate::gitlab::diff_refs(api, repo, number).await?;
    if !refs.head.eq_ignore_ascii_case(&review.head_sha) {
        return Err(AppError::new("moved", "The merge request has new commits: refresh it, then send again"));
    }
    let mut sent = Sent::default();
    let stop = |mut sent: Sent, what: &str, e: AppError| -> Result<Sent> {
        if sent.comments == 0 && !sent.verdict_sent && !sent.text_sent {
            return Err(e);
        }
        sent.failed = Some(format!("{what}: {}", e.message));
        Ok(sent)
    };
    for (id, comment) in comments {
        if let Err(e) = crate::gitlab::comment_on_line(api, repo, number, &refs, comment).await {
            let what = format!("The comment on {}:{} wasn't posted (it and the next ones are still drafts)", comment.path, comment.line);
            return stop(sent, &what, e);
        }
        if let Err(e) = db.remove_draft(key, *id) {
            log::warn!("A comment was posted, but its draft stayed: {}", e.message);
        }
        sent.comments += 1;
    }
    for (id, file) in files {
        if let Err(e) = crate::gitlab::comment_on_file(api, repo, number, &refs, file).await {
            let what = format!("The comment on {} wasn't posted (it and the next ones are still drafts)", file.path);
            return stop(sent, &what, e);
        }
        if let Err(e) = db.remove_draft(key, *id) {
            log::warn!("A comment was posted, but its draft stayed: {}", e.message);
        }
        sent.comments += 1;
    }
    if review.verdict == Verdict::Approve {
        if let Err(e) = crate::gitlab::approve(api, repo, number, &review.head_sha).await {
            return stop(sent, "The approval wasn't given (nor the review's text sent)", e);
        }
        sent.verdict_sent = true;
    }
    if !text.is_empty() {
        if let Err(e) = crate::gitlab::note(api, repo, number, text).await {
            return stop(sent, "The review's text wasn't posted", e);
        }
        let ids: Vec<i64> = loose.iter().map(|d| d.id).collect();
        if let Err(e) = db.remove_drafts(key, &ids) {
            log::warn!("The review's text was posted, but its drafts stayed: {}", e.message);
        }
    }
    sent.text_sent = true;
    sent.verdict_sent = true;
    crate::status::published(db, key, &review.head_sha);
    Ok(sent)
}

/// After a send to GitHub whose answer was lost: whether the review got there anyway. If it did, its drafts go, as
/// after a send that answered, and it is reported sent; if not, nothing changes and it can be sent again without
/// making two. The review is looked for as it would have been sent: by you, on that commit, with that verdict and text.
/// GitLab sends one part at a time and reports what went, so there is nothing to look for there: None.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // a Tauri command takes its arguments one by one
pub async fn review_check_sent(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    sending: tauri::State<'_, Sending>,
    connector: String,
    repo: String,
    number: u64,
    review: Submit,
) -> Result<Option<Sent>> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    check_sha(&review.head_sha)?;
    if connector.kind != Kind::Github {
        return Ok(None);
    }
    let key = pr_key(&connector, &repo, number);
    // Not while it is being sent: the drafts it would remove are the ones going
    let _one_at_a_time = sending.start(&key)?;
    let mut drafts = db.drafts(&key)?;
    if let Some(only) = &review.only {
        drafts.retain(|d| only.contains(&d.id));
    }
    // The comments on files go after the review, one by one: those still drafts are sent again with the next send
    let (on_lines, _, loose) = sort_drafts(&drafts, &review.outside);
    let text = review_text(&review.body, &loose);
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    let Some(url) = crate::github::find_review(&api, &repo, number, &review.head_sha, review.verdict, &text).await? else {
        return Ok(None);
    };
    let ids: Vec<i64> = on_lines.iter().chain(&loose).map(|d| d.id).collect();
    if let Err(e) = db.remove_drafts(&key, &ids) {
        log::warn!("The review was sent, but its drafts stayed: {}", e.message);
    }
    crate::status::published(&db, &key, &review.head_sha);
    Ok(Some(Sent { comments: on_lines.len(), text_sent: true, verdict_sent: true, url: (!url.is_empty()).then_some(url), failed: None }))
}

/// A thread's id as each host gives it: GitHub's GraphQL ids, GitLab's hexadecimal discussion ids
fn check_thread_id(kind: Kind, id: &str) -> Result<()> {
    let ok = match kind {
        Kind::Github => !id.is_empty() && id.len() <= 100 && id.chars().all(|c| c.is_ascii_alphanumeric() || "_-=".contains(c)),
        Kind::Gitlab => !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_hexdigit()),
    };
    if ok { Ok(()) } else { Err(AppError::invalid("Invalid thread")) }
}

/// Answers a review thread at once.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // a Tauri command takes its arguments one by one
pub async fn thread_reply(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    connector: String,
    repo: String,
    number: u64,
    thread: String,
    body: String,
) -> Result<()> {
    let connector: Connector = connector_for(&db, &connector, &repo, number)?;
    check_thread_id(connector.kind, &thread)?;
    let body = check_body(&body, "reply")?;
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    match connector.kind {
        Kind::Github => crate::github::reply(&api, &thread, &body).await,
        Kind::Gitlab => crate::gitlab::reply(&api, &repo, number, &thread, &body).await,
    }
}

/// Resolves a review thread, or opens it again (`resolved: false`).
#[tauri::command]
#[allow(clippy::too_many_arguments)] // a Tauri command takes its arguments one by one
pub async fn thread_resolve(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    connector: String,
    repo: String,
    number: u64,
    thread: String,
    resolved: bool,
) -> Result<()> {
    let connector: Connector = connector_for(&db, &connector, &repo, number)?;
    check_thread_id(connector.kind, &thread)?;
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    match connector.kind {
        Kind::Github => crate::github::resolve(&api, &thread, resolved).await,
        Kind::Gitlab => crate::gitlab::resolve(&api, &repo, number, &thread, resolved).await,
    }
}

/// Posts a comment on the pull request as a whole, at once: it is not part of your review.
#[tauri::command]
pub async fn pr_comment(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    connector: String,
    repo: String,
    number: u64,
    body: String,
) -> Result<()> {
    let connector: Connector = connector_for(&db, &connector, &repo, number)?;
    let body = check_body(&body, "comment")?;
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    let posted = match connector.kind {
        Kind::Github => crate::github::comment(&api, &repo, number, &body).await,
        Kind::Gitlab => crate::gitlab::note(&api, &repo, number, &body).await,
    };
    posted.map_err(|mut e| {
        if e.kind == "network" {
            // It may have reached the host before the answer was lost: posting again could make two
            e.message = format!("{} The comment may have been posted anyway: refresh before posting again.", e.message);
        }
        e
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sorts_drafts_by_where_they_go() {
        let line = Draft { id: 1, path: Some("a.rs".into()), line: Some(3), ..Draft::default() };
        let file = Draft { id: 2, path: Some("a.rs".into()), ..Draft::default() };
        let general = Draft { id: 3, ..Draft::default() };
        let gone = Draft { id: 4, path: Some("b.rs".into()), ..Draft::default() };
        let drafts = [line, file, general, gone];
        let ids = |d: Vec<&Draft>| d.iter().map(|d| d.id).collect::<Vec<_>>();
        let (on_lines, on_files, loose) = sort_drafts(&drafts, &[4]);
        assert_eq!((ids(on_lines), ids(on_files), ids(loose)), (vec![1], vec![2], vec![3, 4]));
        // A comment on a file the diff no longer has goes in the text, under the file's name
        assert_eq!(review_text("", &[&drafts[3]]), "**b.rs**\n\n");
    }

    #[test]
    fn puts_loose_drafts_in_the_reviews_text() {
        let line = Draft { id: 1, path: Some("a.rs".into()), line: Some(3), body: "Gone line".into(), ..Draft::default() };
        let general = Draft { id: 2, body: "Overall".into(), ..Draft::default() };
        assert_eq!(review_text("Thanks", &[&line, &general]), "Thanks\n\n---\n\n**a.rs:3**\n\nGone line\n\n---\n\nOverall");
        assert_eq!(review_text("  ", &[]), "");
        let range = Draft { id: 3, path: Some("a.rs".into()), line: Some(9), start_line: Some(7), body: "Range".into(), ..Draft::default() };
        assert_eq!(review_text("", &[&range]), "**a.rs:7–9**\n\nRange");
    }

    #[test]
    fn sends_one_review_at_a_time_per_pull_request() {
        let sending = Sending::default();
        let first = sending.start("github.com/a/b#1").unwrap();
        assert_eq!(sending.start("github.com/a/b#1").err().map(|e| e.kind), Some("busy"));
        assert!(sending.start("github.com/a/b#2").is_ok());
        drop(first);
        assert!(sending.start("github.com/a/b#1").is_ok());
    }

    #[test]
    fn checks_what_reaches_the_host() {
        assert!(check_body("  ", "comment").is_err());
        assert!(check_body(&"x".repeat(MAX_BODY + 1), "comment").is_err());
        assert_eq!(check_body(" ok ", "comment").unwrap(), "ok");
        for bad in ["", "/etc/passwd", "a/../b", "a\nb"] {
            assert!(check_path(bad).is_err(), "{bad:?}");
        }
        assert!(check_path("src/a b.rs").is_ok());
        assert!(check_thread_id(Kind::Github, "PRRT_kwDOAbc-12=").is_ok());
        assert!(check_thread_id(Kind::Github, "x/../y").is_err());
        assert!(check_thread_id(Kind::Gitlab, "6a9c1750b37d513a43987b574953fceb50b03ce7").is_ok());
        assert!(check_thread_id(Kind::Gitlab, "notes/1").is_err());
        assert!(check_sha(&"a".repeat(40)).is_ok());
        assert!(check_sha("HEAD").is_err());
    }
}
