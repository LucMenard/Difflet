//! Connectors: the code hosts LeafDiff reads pull requests from. A connector is one account on one host: GitHub
//! (github.com), GitHub Enterprise (a server of its own, or `*.ghe.com`), GitLab (gitlab.com) or a self-hosted GitLab.
//! Several can be set up at once; the list shows them all together.
//!
//! The interface makes no network calls: everything goes through here, and tokens never reach it. Each connector's
//! token is kept in Credential Manager under its own entry. A token is only ever sent to its connector's API address,
//! made from the address you typed and fixed paths, never to a URL taken from an answer, and requests don't follow
//! redirects. Only https is accepted.
//!
//! `github.rs` and `gitlab.rs` speak each API and turn what they answer into the shapes below, which the interface
//! shows the same way whatever the host.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use keyring::Entry;
use reqwest::header::{ETAG, HeaderMap, IF_NONE_MATCH};
use reqwest::{Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::Db;
use crate::error::{AppError, Result};

pub(crate) const KEYRING_SERVICE: &str = "com.leafdiff.app";

pub fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(concat!("LeafDiff/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(20))
        // A token must not follow a redirect to another address
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("failed to build HTTP client")
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Github,
    Gitlab,
}

impl Kind {
    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "github" => Ok(Self::Github),
            "gitlab" => Ok(Self::Gitlab),
            _ => Err(AppError::invalid("A connector is GitHub or GitLab")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Gitlab => "gitlab",
        }
    }
}

/// One account on one host. Its token is in Credential Manager, not here.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Connector {
    /// Short and stable: what the rest of the app refers to it by
    pub id: String,
    pub kind: Kind,
    /// What it is called in the list ("GitHub", "Work GitLab")
    pub name: String,
    /// The host's web address, `https://github.com` or `https://gitlab.example.com/gitlab`: pull requests' links start
    /// with it
    pub web: String,
    /// Who the token belongs to
    pub login: String,
}

impl Connector {
    pub fn host(&self) -> String {
        Url::parse(&self.web).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default()
    }

    /// The host with its port when it has one (`gitlab.acme.net:8443`): how Sprocket tells hosts apart
    pub fn authority(&self) -> String {
        match Url::parse(&self.web).ok().and_then(|u| u.port()) {
            Some(port) => format!("{}:{port}", self.host()),
            None => self.host(),
        }
    }

    /// The REST API's base: `https://api.github.com`, `https://api.<name>.ghe.com`, `https://<host>/api/v3` for a GitHub
    /// Enterprise server, `https://<host>/api/v4` for GitLab.
    pub fn api(&self) -> String {
        let host = self.host();
        match self.kind {
            Kind::Github if host == "github.com" => "https://api.github.com".into(),
            Kind::Github if host.ends_with(".ghe.com") => format!("https://api.{host}"),
            Kind::Github => format!("{}/api/v3", self.web),
            Kind::Gitlab => format!("{}/api/v4", self.web),
        }
    }

    /// GitHub's GraphQL endpoint
    pub fn graphql(&self) -> String {
        let host = self.host();
        if host == "github.com" {
            "https://api.github.com/graphql".into()
        } else if host.ends_with(".ghe.com") {
            format!("https://api.{host}/graphql")
        } else {
            format!("{}/api/graphql", self.web)
        }
    }

    pub fn is_github_com(&self) -> bool {
        self.kind == Kind::Github && self.host() == "github.com"
    }

    /// A pull request's link on the host
    pub fn pr_url(&self, repo: &str, number: u64) -> String {
        match self.kind {
            Kind::Github => format!("{}/{repo}/pull/{number}", self.web),
            Kind::Gitlab => format!("{}/{repo}/-/merge_requests/{number}", self.web),
        }
    }

    /// The ref a pull request's head can be fetched from in a clone
    pub fn head_ref(&self, number: u64) -> String {
        match self.kind {
            Kind::Github => format!("refs/pull/{number}/head"),
            Kind::Gitlab => format!("refs/merge-requests/{number}/head"),
        }
    }
}

/// `github.com`, `https://gitlab.example.com/`, `git.example.com:8443/gitlab` → `https://host[:port][/path]`, with no
/// trailing slash. https only, no user, query or fragment.
pub fn normalize_web(input: &str, kind: Kind) -> Result<String> {
    let trimmed = input.trim().trim_end_matches('/');
    let trimmed = if trimmed.is_empty() {
        match kind {
            Kind::Github => "github.com",
            Kind::Gitlab => "gitlab.com",
        }
    } else {
        trimmed
    };
    let with_scheme = if trimmed.contains("://") { trimmed.to_string() } else { format!("https://{trimmed}") };
    let url = Url::parse(&with_scheme).map_err(|_| AppError::invalid("This doesn't look like an address"))?;
    if url.scheme() != "https" {
        return Err(AppError::invalid("Use an https address: the token would travel in the clear otherwise"));
    }
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err(AppError::invalid("Give the host's address alone, like https://github.example.com"));
    }
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    // The API addresses, not the web ones
    let host = match host.as_str() {
        "api.github.com" | "www.github.com" => "github.com".to_string(),
        _ => host,
    };
    // IPv6 literals and names with odd characters can't be told apart from a typo, and Sprocket refuses them
    if !host.split('.').all(|l| !l.is_empty() && l.chars().all(|c| c.is_ascii_alphanumeric() || "-_".contains(c))) {
        return Err(AppError::invalid("Give the host by its name, like git.example.com"));
    }
    let host = match (kind, host.strip_prefix("api.")) {
        // `api.acme.ghe.com` is the API of `acme.ghe.com`
        (Kind::Github, Some(rest)) if rest.ends_with(".ghe.com") => rest.to_string(),
        _ => host,
    };
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    let path = url.path().trim_end_matches('/');
    let path = path.strip_suffix("/api/v3").or_else(|| path.strip_suffix("/api/v4")).unwrap_or(path);
    // Only a self-hosted GitLab is served under a path of its own: on GitHub a path is a pasted page's
    if kind == Kind::Github && !path.is_empty() {
        return Err(AppError::invalid(format!("Give the host's address alone: https://{host}{port}, without {path}")));
    }
    Ok(format!("https://{host}{port}{path}"))
}

fn keychain(e: keyring::Error) -> AppError {
    AppError::new("keychain", e.to_string())
}

/// The name of a connector's entry in Credential Manager.
pub(crate) fn keychain_user(id: &str) -> String {
    format!("connector:{id}")
}

fn entry(id: &str) -> Result<Entry> {
    Entry::new(KEYRING_SERVICE, &keychain_user(id)).map_err(keychain)
}

pub fn token_of(id: &str) -> Result<String> {
    match entry(id)?.get_password() {
        Ok(token) => Ok(token),
        Err(keyring::Error::NoEntry) => Err(AppError::new("auth", "This connector has no token: paste one in Settings › Connectors")),
        Err(e) => Err(keychain(e)),
    }
}

fn save_token(id: &str, token: &str) -> Result<()> {
    entry(id)?.set_password(token).map_err(keychain)
}

fn forget_token(id: &str) -> Result<()> {
    match entry(id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(keychain(e)),
    }
}

/// An answer bigger than this isn't kept: a page of a repository's pull requests can weigh megabytes
const CACHE_ENTRY: usize = 400_000;
/// Past this much kept in all, the cache is emptied
const CACHE_TOTAL: usize = 40_000_000;

#[derive(Default)]
struct Cached {
    /// By connector and URL: the ETag, the answer, and its size as it came
    entries: HashMap<String, (String, Value, usize)>,
    bytes: usize,
}

/// What each host answered before, by connector and URL, with its ETag: a 304 costs nothing against GitHub's rate limit.
/// Bounded in size, so long lists polled every few minutes don't pile up in memory.
#[derive(Default)]
pub struct Cache(Mutex<Cached>);

impl Cache {
    fn get(&self, key: &str) -> Option<(String, Value)> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).entries.get(key).map(|(etag, value, _)| (etag.clone(), value.clone()))
    }

    fn keep(&self, key: &str, etag: String, value: &Value, size: usize) {
        let mut cache = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, _, old)) = cache.entries.remove(key) {
            cache.bytes -= old;
        }
        if size > CACHE_ENTRY {
            return;
        }
        if cache.bytes + size > CACHE_TOTAL {
            cache.entries.clear();
            cache.bytes = 0;
        }
        cache.entries.insert(key.to_string(), (etag, value.clone(), size));
        cache.bytes += size;
    }

    fn forget(&self, connector: &str) {
        let prefix = format!("{connector} ");
        let mut cache = self.0.lock().unwrap_or_else(|e| e.into_inner());
        cache.entries.retain(|k, _| !k.starts_with(&prefix));
        cache.bytes = cache.entries.values().map(|(_, _, size)| size).sum();
    }
}

/// A connector with its token, ready to call its API.
pub struct Api<'a> {
    pub http: &'a reqwest::Client,
    pub cache: &'a Cache,
    pub connector: &'a Connector,
    pub token: &'a str,
}

/// An answer: its body, and the headers the providers read (pagination)
pub struct Answer {
    pub body: Value,
    pub headers: HeaderMap,
}

impl Api<'_> {
    fn label(&self) -> &'static str {
        match self.connector.kind {
            Kind::Github => "GitHub",
            Kind::Gitlab => "GitLab",
        }
    }

    pub fn network(&self, e: reqwest::Error) -> AppError {
        if e.is_connect() || e.is_timeout() {
            AppError::new("network", format!("Couldn't reach {} ({}). Check your connection or VPN.", self.connector.name, self.connector.host()))
        } else {
            AppError::new("network", e.to_string())
        }
    }

    /// A request to `url`, which must start with the connector's API address: the token goes nowhere else.
    pub async fn send(&self, method: Method, url: &str, body: Option<&Value>) -> Result<Answer> {
        self.send_with(method, url, body, true).await
    }

    /// `cached`: whether a GET may be answered from what the host said before (a 304). Not for GitLab's paged lists,
    /// whose page count comes in headers a 304 may not carry.
    async fn send_with(&self, method: Method, url: &str, body: Option<&Value>, cached: bool) -> Result<Answer> {
        let cacheable = cached && method == Method::GET;
        let api = self.connector.api();
        let graphql = self.connector.graphql();
        if !(url.starts_with(&format!("{api}/")) || url == graphql) {
            return Err(AppError::invalid("Refused to send a token outside its connector's API"));
        }
        let mut request = self.http.request(method.clone(), url).bearer_auth(self.token);
        request = match self.connector.kind {
            Kind::Github => {
                let r = request.header(reqwest::header::ACCEPT, "application/vnd.github+json");
                // GitHub Enterprise Server may predate API versions
                if self.connector.is_github_com() || self.connector.host().ends_with(".ghe.com") {
                    r.header("X-GitHub-Api-Version", "2022-11-28")
                } else {
                    r
                }
            }
            Kind::Gitlab => request,
        };
        let cache_key = format!("{} {url}", self.connector.id);
        let cached = if cacheable { self.cache.get(&cache_key) } else { None };
        if let Some((etag, _)) = &cached {
            request = request.header(IF_NONE_MATCH, etag);
        }
        if let Some(body) = body {
            request = request.json(body);
        }
        let response = request.send().await.map_err(|e| self.network(e))?;
        let status = response.status();
        let headers = response.headers().clone();
        if status == StatusCode::NOT_MODIFIED
            && let Some((_, value)) = cached
        {
            return Ok(Answer { body: value, headers });
        }
        let bytes = response.bytes().await.map_err(|e| self.network(e))?;
        let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if !status.is_success() {
            return Err(self.refusal(status, &headers, &value));
        }
        if cacheable
            && let Some(etag) = headers.get(ETAG).and_then(|v| v.to_str().ok())
        {
            self.cache.keep(&cache_key, etag.to_string(), &value, bytes.len());
        }
        Ok(Answer { body: value, headers })
    }

    pub async fn get(&self, path: &str) -> Result<Answer> {
        self.send(Method::GET, &format!("{}{path}", self.connector.api()), None).await
    }

    /// A GET whose answer is always the host's own, headers included
    pub async fn get_fresh(&self, path: &str) -> Result<Answer> {
        self.send_with(Method::GET, &format!("{}{path}", self.connector.api()), None, false).await
    }

    /// Why the host refused a call, in words: a token it doesn't take, the rate limit, or a permission the token lacks.
    pub fn refusal(&self, status: StatusCode, headers: &HeaderMap, body: &Value) -> AppError {
        let label = self.label();
        let message = body["message"].as_str().or(body["error_description"].as_str()).or(body["error"].as_str()).unwrap_or_default();
        // GitHub says why a write was refused in `errors` ("Can not approve your own pull request"), its message being
        // only "Unprocessable Entity"; GitLab sometimes gives `message` as an object or a list
        let details: Vec<String> = body["errors"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|e| e.as_str().map(str::to_string).or_else(|| e["message"].as_str().map(str::to_string)))
            .chain(if body["message"].is_object() || body["message"].is_array() { Some(body["message"].to_string()) } else { None })
            .collect();
        let joined = if details.is_empty() { message.to_string() } else if message.is_empty() { details.join("; ") } else { format!("{message}: {}", details.join("; ")) };
        let said = joined.as_str();
        let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
        let name = &self.connector.name;
        match status {
            StatusCode::UNAUTHORIZED => AppError::new(
                "auth",
                format!("{name} refused the token ({}): paste a new one in Settings › Connectors", if said.is_empty() { "401" } else { said }),
            ),
            StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS
                if header("x-ratelimit-remaining") == "0" || header("ratelimit-remaining") == "0" || said.contains("rate limit") =>
            {
                AppError::new("forge", format!("{name}'s rate limit is reached for now: try again in a few minutes"))
            }
            _ => {
                let wanted = header("x-accepted-github-permissions");
                let mut message = if said.is_empty() { format!("{label} answered {status}") } else { format!("{label}: {said}") };
                if !wanted.is_empty() {
                    message.push_str(&format!(". The token needs these permissions: {wanted}"));
                } else if status == StatusCode::NOT_FOUND {
                    message.push_str(". The token may not reach this project");
                } else if status == StatusCode::FORBIDDEN && self.connector.kind == Kind::Gitlab {
                    message.push_str(". The token needs the api scope to post (read_api to read)");
                }
                AppError::new("forge", message)
            }
        }
    }
}

/// A repository's path on its host: `owner/name` on GitHub, `group/sub/project` on GitLab. It ends up in URLs and in
/// what agents are told, so only plain names are taken.
pub fn check_repo(kind: Kind, repo: &str) -> Result<()> {
    let name_ok = |s: &str| {
        !s.is_empty() && s.len() <= 100 && !s.starts_with(['.', '-']) && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    };
    let parts: Vec<&str> = repo.split('/').collect();
    let count_ok = match kind {
        Kind::Github => parts.len() == 2,
        Kind::Gitlab => (2..=20).contains(&parts.len()),
    };
    if count_ok && parts.iter().all(|p| name_ok(p)) {
        Ok(())
    } else {
        Err(AppError::invalid(match kind {
            Kind::Github => "A repository looks like owner/name",
            Kind::Gitlab => "A project looks like group/name or group/subgroup/name",
        }))
    }
}

pub fn check_pr(kind: Kind, repo: &str, number: u64) -> Result<()> {
    check_repo(kind, repo)?;
    if number == 0 {
        return Err(AppError::invalid("Invalid pull request number"));
    }
    Ok(())
}

/// The connector of that id, with checks on the pull request named
pub fn connector_for(db: &Db, id: &str, repo: &str, number: u64) -> Result<Connector> {
    let connector = db.connector(id)?.ok_or_else(|| AppError::new("notFound", "This connector was removed"))?;
    check_pr(connector.kind, repo, number)?;
    Ok(connector)
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub login: String,
    pub name: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrSummary {
    pub connector: String,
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
    pub created_at: String,
    pub labels: Vec<Label>,
    /// The head commit's checks, when the list itself says (GitLab's pipeline); GitHub's come from `pr_checks`
    pub checks: Option<String>,
    /// The list itself says it can't merge for conflicts (GitLab's); GitHub's conflicts come from `pr_checks`
    pub conflicts: bool,
    /// Its head commit, when the list itself says (GitLab's); GitHub's comes from `pr_checks`
    pub head_sha: Option<String>,
}

/// What a host says of a listed pull request beyond the list: its checks, its reviews, whether it merges cleanly
#[derive(Serialize, Debug, PartialEq, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct PrState {
    /// `SUCCESS`, `FAILURE`, `PENDING`, `ERROR`, `EXPECTED`; none without checks
    pub checks: Option<String>,
    /// What its reviews add up to: `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, or `NONE` (no review yet, and
    /// none required). None when the host didn't say.
    pub review: Option<String>,
    /// `MERGEABLE`, `CONFLICTING`, or `UNKNOWN` while GitHub works it out. None when the host didn't say.
    pub mergeable: Option<String>,
    /// Its head commit: a review published at an older one is no longer done
    pub head_sha: Option<String>,
}

/// The states of pull requests, by `repo#number`
#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PrStates {
    pub prs: HashMap<String, PrState>,
    /// Whether the host gave reviews and conflicts too: a GitHub Enterprise server that refuses them gives checks only
    pub reviews: bool,
}

/// A label (a tag) on a pull request
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct Label {
    pub name: String,
    /// `#rrggbb`, or none when the host gave nothing usable
    pub color: Option<String>,
}

/// A label's colour as `#rrggbb`: it ends up in a style, so six hexadecimal digits and nothing else
pub fn label_color(raw: &str) -> Option<String> {
    let hex = raw.trim().trim_start_matches('#');
    (hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit())).then(|| format!("#{}", hex.to_ascii_lowercase()))
}

/// What a list call found: the pull requests read, and how many the host says there are in all
#[derive(Default, Debug)]
pub struct Listed {
    pub items: Vec<PrSummary>,
    pub total: u64,
    /// The host has more than was read
    pub cut: bool,
    /// What couldn't be read, the rest being there (a repository, a page)
    pub warnings: Vec<String>,
}

impl Listed {
    /// Adds what another call found
    pub fn add(&mut self, other: Listed) {
        self.total += other.total;
        self.cut |= other.cut;
        self.items.extend(other.items);
        self.warnings.extend(other.warnings);
    }
}

/// How many repositories "All" reads at once
pub const REPOS_AT_ONCE: usize = 5;

/// The most repositories "All" asks about, per connector
const MAX_REPOS: usize = 30;
/// The most pull requests whose checks are asked for at once
const MAX_CHECKS: usize = 300;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Reviewer {
    pub name: String,
    /// `REQUESTED`, `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`…
    pub state: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThreadComment {
    pub id: String,
    pub author: Option<String>,
    pub body: String,
    pub created_at: String,
    pub url: String,
}

/// A review thread: comments people left on a line (a GitLab discussion).
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub path: String,
    /// None when the line is no longer in the diff
    pub line: Option<u64>,
    /// Which version `line` counts in: the base's for a thread on a removed line
    pub side: crate::db::Side,
    /// The line it was left on, for a thread whose line is no longer in the diff
    pub original_line: Option<u64>,
    pub start_line: Option<u64>,
    pub resolved: bool,
    /// Whether you may resolve it (or unresolve it, when it is resolved)
    pub can_resolve: bool,
    pub outdated: bool,
    pub diff_hunk: Option<String>,
    pub comments: Vec<ThreadComment>,
}

/// What a conversation entry is
#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum NoteKind {
    /// A comment on the pull request as a whole
    Comment,
    /// A review sent: its verdict, and its text when it has one
    Review,
    /// Something done: commits pushed, merged, closed, a review asked for
    Event,
}

/// One entry of the pull request's conversation, outside the threads on lines.
#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub kind: NoteKind,
    pub author: Option<String>,
    /// Written by an app or a bot rather than a person
    pub bot: bool,
    /// What a comment or a review says; for an event, what was done ("merged this")
    pub body: String,
    /// A review's verdict: `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED` or `DISMISSED`
    pub state: Option<String>,
    pub created_at: String,
    pub url: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrDetail {
    pub connector: String,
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
    /// The head commit's checks together: `SUCCESS`, `FAILURE`, `PENDING`, `ERROR`, `EXPECTED`; None when it has none or
    /// the token can't read them
    pub checks: Option<String>,
    pub threads: Vec<Thread>,
    /// Comments on the pull request as a whole, reviews and events, oldest first
    pub conversation: Vec<Note>,
    /// What the host couldn't give (a part the token may not read)
    pub warnings: Vec<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrFile {
    pub path: String,
    pub previous_path: Option<String>,
    /// `added`, `removed`, `modified`, `renamed`
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
    /// The unified diff; None for a binary file or one too large to show
    pub patch: Option<String>,
}

/// `+` and `-` lines of a unified diff, for hosts that don't count them
pub fn count_lines(patch: &str) -> (u64, u64) {
    let mut added = 0;
    let mut removed = 0;
    // File headers (`--- a/x`, `+++ b/x`) come before the first hunk; after it, a `---` line is a removed `--` line
    for line in patch.lines().skip_while(|l| !l.starts_with("@@")) {
        if line.starts_with('+') {
            added += 1;
        } else if line.starts_with('-') {
            removed += 1;
        }
    }
    (added, removed)
}

/// What a token looks like, to tell a cut or wrong paste from a refused token without showing its secret part: its kind
/// (from the prefix each host gives) and its length.
fn shape(token: &str) -> String {
    let kind = [
        ("github_pat_", "a GitHub fine-grained token"),
        ("ghp_", "a GitHub classic token"),
        ("gho_", "a GitHub OAuth token"),
        ("glpat-", "a GitLab personal access token"),
        ("gloas-", "a GitLab OAuth token"),
    ]
    .iter()
    .find(|(prefix, _)| token.starts_with(prefix))
    .map(|(_, kind)| *kind);
    let length = token.chars().count();
    match kind {
        Some(kind) => format!("looks like {kind}, {length} characters long"),
        None => format!("has no prefix LeafDiff knows, and is {length} characters long"),
    }
}

async fn user(api: &Api<'_>) -> Result<User> {
    match api.connector.kind {
        Kind::Github => crate::github::user(api).await,
        Kind::Gitlab => crate::gitlab::user(api).await,
    }
}

/// The token as GitHub or GitLab showed it, checked for stray characters
fn clean_token(token: &str) -> Result<String> {
    let token = token.trim().to_string();
    if token.is_empty() || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(AppError::invalid("Paste the token as it was shown, in one piece"));
    }
    Ok(token)
}

/// Checks the token with the host, saying where it asked and what the token looked like when refused
async fn check_token(http: &reqwest::Client, cache: &Cache, connector: &Connector, token: &str) -> Result<User> {
    let api = Api { http, cache, connector, token };
    user(&api).await.map_err(|mut e| {
        e.message = format!("{} (asked {}). The token pasted {}.", e.message, connector.api(), shape(token));
        e
    })
}

fn new_id() -> String {
    // The clock's nanoseconds: connectors are added by hand, one at a time
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
    format!("c{:x}", nanos & 0xffff_ffff_ffff)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewConnector {
    kind: String,
    name: Option<String>,
    address: Option<String>,
    token: String,
}

#[tauri::command]
pub fn connectors_list(db: tauri::State<'_, Db>) -> Result<Vec<Connector>> {
    db.connectors()
}

/// Checks the token with the host, then keeps the connector (and its token in Credential Manager).
#[tauri::command]
pub async fn connector_add(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    connector: NewConnector,
) -> Result<Connector> {
    let kind = Kind::parse(&connector.kind)?;
    let web = normalize_web(connector.address.as_deref().unwrap_or_default(), kind)?;
    let token = clean_token(&connector.token)?;
    let mut made = Connector { id: new_id(), kind, name: String::new(), web, login: String::new() };
    made.name = connector
        .name
        .map(|n| n.trim().chars().take(60).collect::<String>())
        .filter(|n| !n.is_empty() && !n.chars().any(char::is_control))
        .unwrap_or_else(|| default_name(&made));
    let user = check_token(&http, &cache, &made, &token).await?;
    made.login = user.login;
    if db.connectors()?.iter().any(|c| c.web == made.web && c.login == made.login) {
        return Err(AppError::invalid(format!("{} is already connected as {}", made.web, made.login)));
    }
    save_token(&made.id, &token)?;
    db.add_connector(&made)?;
    Ok(made)
}

fn default_name(c: &Connector) -> String {
    match c.kind {
        Kind::Github if c.host() == "github.com" => "GitHub".into(),
        Kind::Gitlab if c.host() == "gitlab.com" => "GitLab".into(),
        _ => c.host(),
    }
}

/// A new token for a connector, checked first; it must belong to the same account.
#[tauri::command]
pub async fn connector_set_token(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    id: String,
    token: String,
) -> Result<Connector> {
    let connector = db.connector(&id)?.ok_or_else(|| AppError::new("notFound", "This connector was removed"))?;
    let token = clean_token(&token)?;
    cache.forget(&id);
    let user = check_token(&http, &cache, &connector, &token).await?;
    if user.login != connector.login {
        return Err(AppError::invalid(format!(
            "This token belongs to {}, not {}: add it as another connector",
            user.login, connector.login
        )));
    }
    save_token(&id, &token)?;
    Ok(connector)
}

#[tauri::command]
pub fn connector_remove(cache: tauri::State<'_, Cache>, db: tauri::State<'_, Db>, id: String) -> Result<()> {
    cache.forget(&id);
    forget_token(&id)?;
    db.remove_connector(&id)
}

/// One connector's tab of the list, or why it couldn't be read
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListPart {
    connector: String,
    items: Vec<PrSummary>,
    /// How many the host says there are, when it says
    total: u64,
    /// The host has more than `items`: the list was cut
    cut: bool,
    /// What couldn't be read, the rest being there
    warnings: Vec<String>,
    error: Option<AppError>,
}

/// The repositories asked about, checked: plain paths only, each once, and the first `MAX_REPOS` of them; with how
/// many were left out for being too many
fn checked_repos(kind: Kind, repos: Option<&Vec<String>>) -> (Vec<String>, usize) {
    let mut out: Vec<String> = Vec::new();
    for repo in repos.into_iter().flatten() {
        if check_repo(kind, repo).is_ok() && !out.iter().any(|r| r.eq_ignore_ascii_case(repo)) {
            out.push(repo.clone());
        }
    }
    let left_out = out.len().saturating_sub(MAX_REPOS);
    out.truncate(MAX_REPOS);
    (out, left_out)
}

/// A pull request read twice (it moved up between two pages) is kept once
fn once(items: Vec<PrSummary>) -> Vec<PrSummary> {
    let mut seen = std::collections::HashSet::new();
    items.into_iter().filter(|pr| seen.insert((pr.repo.to_ascii_lowercase(), pr.number))).collect()
}

/// A tab of the list, from every connector at once: `review`, `mine`, `done`, or `all`, every open pull request of the
/// repositories given per connector (`{connectorId: [repo]}`).
#[tauri::command]
pub async fn pr_list(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    tab: String,
    repos: Option<HashMap<String, Vec<String>>>,
) -> Result<Vec<ListPart>> {
    if !["review", "mine", "done", "all"].contains(&tab.as_str()) {
        return Err(AppError::invalid("Unknown list"));
    }
    let connectors = db.connectors()?;
    let parts = connectors.iter().map(|connector| {
        let (http, cache, tab) = (&*http, &*cache, tab.as_str());
        let (repos, left_out) = checked_repos(connector.kind, repos.as_ref().and_then(|r| r.get(&connector.id)));
        async move {
            let result = async {
                if tab == "all" && repos.is_empty() {
                    return Ok(Listed::default());
                }
                let token = token_of(&connector.id)?;
                let api = Api { http, cache, connector, token: &token };
                match connector.kind {
                    Kind::Github => crate::github::list(&api, tab, &repos).await,
                    Kind::Gitlab => crate::gitlab::list(&api, tab, &repos).await,
                }
            }
            .await;
            match result {
                Ok(mut found) => {
                    if tab == "all" && left_out > 0 {
                        found.warnings.push(format!("Only {MAX_REPOS} repositories are listed: {left_out} more are followed"));
                    }
                    let items = once(found.items);
                    ListPart { connector: connector.id.clone(), total: found.total.max(items.len() as u64), items, cut: found.cut, warnings: found.warnings, error: None }
                }
                Err(e) => ListPart { connector: connector.id.clone(), items: Vec::new(), total: 0, cut: false, warnings: Vec::new(), error: Some(e) },
            }
        }
    });
    // Together: one slow host doesn't hold the others back
    Ok(futures_util::future::join_all(parts).await)
}

#[derive(Deserialize)]
pub struct PrKey {
    repo: String,
    number: u64,
}

/// The state of pull requests of one connector, by `repo#number`: their checks (CI), what their reviews add up to
/// and whether they merge cleanly. Asked apart from the list, so a host that doesn't answer it leaves the list as it
/// is. A pull request the host didn't find isn't in the answer.
#[tauri::command]
pub async fn pr_checks(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    connector: String,
    prs: Vec<PrKey>,
) -> Result<PrStates> {
    let connector = db.connector(&connector)?.ok_or_else(|| AppError::new("notFound", "This connector was removed"))?;
    let prs: Vec<(String, u64)> = prs.into_iter().filter(|p| check_pr(connector.kind, &p.repo, p.number).is_ok()).map(|p| (p.repo, p.number)).take(MAX_CHECKS).collect();
    if prs.is_empty() {
        // Nothing asked, so nothing refused
        return Ok(PrStates { prs: HashMap::new(), reviews: true });
    }
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    match connector.kind {
        Kind::Github => crate::github::states(&api, &prs).await,
        // GitLab's lists say the pipeline and the conflicts themselves when they do (see `PrSummary`); approvals
        // would take a call per merge request
        Kind::Gitlab => Ok(PrStates::default()),
    }
}

/// The pull request as its host describes it now.
pub async fn read_detail(http: &reqwest::Client, cache: &Cache, connector: &Connector, repo: &str, number: u64) -> Result<PrDetail> {
    let token = token_of(&connector.id)?;
    let api = Api { http, cache, connector, token: &token };
    match connector.kind {
        Kind::Github => crate::github::detail(&api, repo, number).await,
        Kind::Gitlab => crate::gitlab::detail(&api, repo, number).await,
    }
}

/// The pull request: what it is, its reviewers, its checks and its review threads.
#[tauri::command]
pub async fn pr_detail(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    connector: String,
    repo: String,
    number: u64,
) -> Result<PrDetail> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    read_detail(&http, &cache, &connector, &repo, number).await
}

/// The files the pull request changes, with their diffs.
#[tauri::command]
pub async fn pr_files(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    connector: String,
    repo: String,
    number: u64,
) -> Result<Vec<PrFile>> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    match connector.kind {
        Kind::Github => crate::github::files(&api, &repo, number).await,
        Kind::Gitlab => crate::gitlab::files(&api, &repo, number).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connector(kind: Kind, web: &str) -> Connector {
        Connector { id: "c1".into(), kind, name: "x".into(), web: web.into(), login: "luc".into() }
    }

    #[test]
    fn makes_each_hosts_api_address() {
        let gh = connector(Kind::Github, "https://github.com");
        assert_eq!((gh.api(), gh.graphql()), ("https://api.github.com".into(), "https://api.github.com/graphql".into()));
        let cloud = connector(Kind::Github, "https://acme.ghe.com");
        assert_eq!((cloud.api(), cloud.graphql()), ("https://api.acme.ghe.com".into(), "https://api.acme.ghe.com/graphql".into()));
        let server = connector(Kind::Github, "https://git.acme.net");
        assert_eq!((server.api(), server.graphql()), ("https://git.acme.net/api/v3".into(), "https://git.acme.net/api/graphql".into()));
        let lab = connector(Kind::Gitlab, "https://gitlab.acme.net/gitlab");
        assert_eq!(lab.api(), "https://gitlab.acme.net/gitlab/api/v4");
        assert_eq!(lab.pr_url("team/sub/app", 7), "https://gitlab.acme.net/gitlab/team/sub/app/-/merge_requests/7");
        assert_eq!(lab.head_ref(7), "refs/merge-requests/7/head");
        assert_eq!(server.pr_url("a/b", 3), "https://git.acme.net/a/b/pull/3");
    }

    #[test]
    fn takes_https_host_addresses_only() {
        let ok = |s: &str, k| normalize_web(s, k).unwrap();
        assert_eq!(ok("", Kind::Github), "https://github.com");
        assert_eq!(ok("", Kind::Gitlab), "https://gitlab.com");
        assert_eq!(ok("https://api.github.com/", Kind::Github), "https://github.com");
        assert_eq!(ok("Git.Acme.net/", Kind::Github), "https://git.acme.net");
        assert_eq!(ok("https://git.acme.net/api/v3", Kind::Github), "https://git.acme.net");
        assert_eq!(ok("gitlab.acme.net:8443/gitlab/", Kind::Gitlab), "https://gitlab.acme.net:8443/gitlab");
        assert_eq!(ok("https://api.acme.ghe.com", Kind::Github), "https://acme.ghe.com");
        assert_eq!(ok("https://gitlab", Kind::Gitlab), "https://gitlab");
        for bad in [
            "http://git.acme.net",
            "https://luc:pw@git.acme.net",
            "https://git.acme.net/?x=1",
            "ftp://x",
            "https://github.com/orgs/acme",
            "https://[::1]:8443",
        ] {
            assert!(normalize_web(bad, Kind::Github).is_err(), "{bad}");
        }
    }

    #[test]
    fn takes_plain_repository_paths_per_host() {
        assert!(check_pr(Kind::Github, "acme/shop", 1).is_ok());
        assert!(check_pr(Kind::Github, "acme/shop", 0).is_err());
        assert!(check_repo(Kind::Github, "acme/team/shop").is_err());
        assert!(check_repo(Kind::Gitlab, "acme/team/shop").is_ok());
        for bad in ["acme", "acme/", "/shop", "acme/../x", "acme/.git", "a b/c", "acme/-x"] {
            assert!(check_repo(Kind::Gitlab, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn counts_lines_and_describes_tokens_without_showing_them() {
        assert_eq!(count_lines("--- a\n+++ b\n@@ -1 +1 @@\n-a\n+b\n+c\n ctx"), (2, 1));
        // GitLab's hunks have no file headers: a removed `-- comment` line is a removed line
        assert_eq!(count_lines("@@ -1,2 +1 @@\n--- a SQL comment\n-x\n+y"), (1, 2));
        assert_eq!(shape(&format!("github_pat_{}", "x".repeat(82))), "looks like a GitHub fine-grained token, 93 characters long");
        assert!(shape("glpat-abc").contains("GitLab"));
        assert!(shape("hunter2").contains("no prefix"));
    }

    /// Against a real host, with a token from the environment (never saved):
    /// `$env:LEAFDIFF_KIND="github"; $env:LEAFDIFF_ADDRESS="git.acme.net"; $env:LEAFDIFF_TOKEN="…"; cargo test -- --ignored live`
    #[test]
    #[ignore]
    fn live_reads_the_user_the_lists_and_one_pull_request() {
        let var = |k: &str| std::env::var(k).unwrap_or_default();
        let kind = Kind::parse(&var("LEAFDIFF_KIND")).expect("LEAFDIFF_KIND is github or gitlab");
        let web = normalize_web(&var("LEAFDIFF_ADDRESS"), kind).unwrap();
        let token = var("LEAFDIFF_TOKEN");
        tauri::async_runtime::block_on(async {
            let http = build_http_client();
            let cache = Cache::default();
            let mut c = Connector { id: "live".into(), kind, name: "live".into(), web, login: String::new() };
            println!("API {} · GraphQL {}", c.api(), c.graphql());
            let user = check_token(&http, &cache, &c, &token).await.map_err(|e| e.message).unwrap();
            println!("signed in as {}", user.login);
            c.login = user.login;
            let api = Api { http: &http, cache: &cache, connector: &c, token: &token };
            let mut first = None;
            let mut repos: Vec<String> = Vec::new();
            let list_of = |tab: &'static str, repos: Vec<String>| {
                let api = &api;
                async move {
                    match kind {
                        Kind::Github => crate::github::list(api, tab, &repos).await,
                        Kind::Gitlab => crate::gitlab::list(api, tab, &repos).await,
                    }
                }
            };
            for tab in ["review", "mine", "done"] {
                match list_of(tab, Vec::new()).await {
                    Ok(found) => {
                        let labels = found.items.iter().map(|p| p.labels.len()).sum::<usize>();
                        println!("{tab}: {} read of {} · {labels} labels", found.items.len(), found.total);
                        if tab != "done" {
                            for p in &found.items {
                                if !repos.contains(&p.repo) {
                                    repos.push(p.repo.clone());
                                }
                            }
                        }
                        first = first.or_else(|| found.items.into_iter().next());
                    }
                    Err(e) => println!("{tab}: {}", e.message),
                }
            }
            // "All": every open pull request of the repositories seen in To review and Mine
            match list_of("all", repos.clone()).await {
                Ok(found) => {
                    println!("all, in {} repositories: {} read of {}", repos.len(), found.items.len(), found.total);
                    if kind == Kind::Github {
                        let keys: Vec<(String, u64)> = found.items.iter().map(|p| (p.repo.clone(), p.number)).collect();
                        match crate::github::states(&api, &keys).await {
                            Ok(states) => {
                                let count = |of: fn(&PrState) -> Option<&str>| {
                                    let mut counts: std::collections::BTreeMap<&str, usize> = Default::default();
                                    for state in states.prs.values() {
                                        *counts.entry(of(state).unwrap_or("(none)")).or_default() += 1;
                                    }
                                    counts
                                };
                                println!("states for {} of them, reviews and conflicts given: {}", states.prs.len(), states.reviews);
                                println!("  checks: {:?}", count(|s| s.checks.as_deref()));
                                println!("  review: {:?}", count(|s| s.review.as_deref()));
                                println!("  mergeable: {:?}", count(|s| s.mergeable.as_deref()));
                            }
                            Err(e) => println!("states: {}", e.message),
                        }
                    } else {
                        println!("checks from the list: {}", found.items.iter().filter(|p| p.checks.is_some()).count());
                    }
                }
                Err(e) => println!("all: {}", e.message),
            }
            let Some(pr) = first else { return println!("no pull request to read") };
            let detail = match kind {
                Kind::Github => crate::github::detail(&api, &pr.repo, pr.number).await,
                Kind::Gitlab => crate::gitlab::detail(&api, &pr.repo, pr.number).await,
            };
            match detail {
                Ok(d) => println!("{}#{}: {} · head {} · checks {:?} · {} threads · warnings {:?}", d.repo, d.number, d.title, d.head_sha, d.checks, d.threads.len(), d.warnings),
                Err(e) => println!("detail: {}", e.message),
            }
            let files = match kind {
                Kind::Github => crate::github::files(&api, &pr.repo, pr.number).await,
                Kind::Gitlab => crate::gitlab::files(&api, &pr.repo, pr.number).await,
            };
            match files {
                Ok(f) => println!("{} files, {} with a diff", f.len(), f.iter().filter(|x| x.patch.is_some()).count()),
                Err(e) => println!("files: {}", e.message),
            }
        });
    }

    #[test]
    fn takes_label_colours_as_six_hex_digits_and_repositories_once() {
        assert_eq!(label_color("D73A4A").as_deref(), Some("#d73a4a"));
        assert_eq!(label_color("#428BCA").as_deref(), Some("#428bca"));
        for bad in ["red", "#fff", "d73a4a;background:url(x)", "", "zzzzzz"] {
            assert_eq!(label_color(bad), None, "{bad}");
        }
        let asked = vec!["acme/shop".to_string(), "Acme/Shop".into(), "../x".into(), "acme/infra".into()];
        assert_eq!(checked_repos(Kind::Github, Some(&asked)), (vec!["acme/shop".to_string(), "acme/infra".into()], 0));
        assert!(checked_repos(Kind::Github, None).0.is_empty());
        let many: Vec<String> = (0..50).map(|i| format!("acme/r{i}")).collect();
        let (kept, left_out) = checked_repos(Kind::Github, Some(&many));
        assert_eq!((kept.len(), left_out), (MAX_REPOS, 20));
    }

    #[test]
    fn keeps_small_answers_only_and_a_pull_request_once() {
        let cache = Cache::default();
        let value = serde_json::json!({ "a": 1 });
        cache.keep("c1 https://x/a", "e1".into(), &value, 100);
        cache.keep("c1 https://x/big", "e2".into(), &value, CACHE_ENTRY + 1);
        assert!(cache.get("c1 https://x/a").is_some());
        assert!(cache.get("c1 https://x/big").is_none());
        // The same URL again replaces its entry, and the count of bytes follows
        cache.keep("c1 https://x/a", "e3".into(), &value, 50);
        assert_eq!(cache.0.lock().unwrap().bytes, 50);
        cache.keep("c2 https://x/a", "e4".into(), &value, 10);
        cache.forget("c1");
        assert_eq!((cache.get("c1 https://x/a").is_none(), cache.0.lock().unwrap().bytes), (true, 10));

        let pr = |repo: &str, number: u64| PrSummary {
            connector: "c1".into(),
            repo: repo.into(),
            number,
            title: "t".into(),
            author: None,
            updated_at: String::new(),
            draft: false,
            state: "open".into(),
            url: String::new(),
            comments: 0,
            created_at: String::new(),
            labels: Vec::new(),
            checks: None,
            conflicts: false,
            head_sha: None,
        };
        let kept = once(vec![pr("acme/shop", 1), pr("acme/shop", 2), pr("Acme/Shop", 1), pr("acme/infra", 1)]);
        assert_eq!(kept.iter().map(|p| (p.repo.as_str(), p.number)).collect::<Vec<_>>(), vec![("acme/shop", 1), ("acme/shop", 2), ("acme/infra", 1)]);
    }

    #[test]
    fn sends_tokens_only_to_the_connectors_api() {
        tauri::async_runtime::block_on(async {
            let http = build_http_client();
            let cache = Cache::default();
            let c = connector(Kind::Github, "https://github.com");
            let api = Api { http: &http, cache: &cache, connector: &c, token: "t" };
            let e = api.send(Method::GET, "https://evil.example/x", None).await.err().unwrap();
            assert!(e.message.contains("outside"));
            let e = api.send(Method::GET, "https://api.github.com.evil.example/x", None).await.err().unwrap();
            assert!(e.message.contains("outside"));
        });
    }
}
