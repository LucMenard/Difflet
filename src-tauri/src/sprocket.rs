//! Sprocket, the app that runs the agents: signing in to it, and the calls LeafDiff makes (the workflows offered
//! for pull requests, a pull request's runs and their findings, starting or stopping a review, and questions).
//!
//! Taken from Tracket's client. The address and token are kept in Credential Manager and the token never reaches the
//! interface. `http://` is accepted for this computer only (Sprocket listens on 127.0.0.1); anything else needs https.

use keyring::Entry;
use reqwest::{Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::checkout::{Checkout, checkout_for};
use crate::db::{Db, pr_key};
use crate::error::{AppError, Result};
use crate::forge::{Connector, connector_for};

const KEYRING_SERVICE: &str = "com.leafdiff.app";
pub(crate) const KEYRING_USER: &str = "sprocket";
/// Where Sprocket keeps its own token, read once at sign-in when Sprocket runs on this computer
const SPROCKET_SERVICE: &str = "sprocket";
const SPROCKET_USER: &str = "api-token";
/// How this app names itself to Sprocket, before the person's name. Still its old name: Sprocket shows "Started from
/// Difflet" for it, and takes a name it doesn't know for Tracket's. To change once Sprocket knows LeafDiff.
pub(crate) const SENDER: &str = "Difflet";
/// Sprocket's limits on a question and its context
const MAX_QUESTION: usize = 4000;
const MAX_CONTEXT: usize = 20000;

/// The HTTP client for Sprocket: never through a proxy, so the token for 127.0.0.1 can't go to one.
pub struct SprocketHttp(reqwest::Client);

impl SprocketHttp {
    pub fn new() -> Self {
        Self(
            reqwest::Client::builder()
                .user_agent(concat!("LeafDiff/", env!("CARGO_PKG_VERSION")))
                .timeout(std::time::Duration::from_secs(20))
                .no_proxy()
                .build()
                .expect("failed to build HTTP client"),
        )
    }
}

impl std::ops::Deref for SprocketHttp {
    type Target = reqwest::Client;
    fn deref(&self) -> &reqwest::Client {
        &self.0
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Connection {
    address: String,
    token: String,
}

/// What the interface may know about the connection.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SprocketSession {
    address: String,
    /// False when Sprocket doesn't answer (closed, or the token changed); the address is kept
    reachable: bool,
    version: Option<String>,
    /// Whether its agents can run (its agent host is ready)
    agents_ready: bool,
    message: Option<String>,
}

fn error(message: impl Into<String>) -> AppError {
    AppError::new("sprocket", message)
}

fn keychain(e: impl ToString) -> AppError {
    AppError::new("keychain", e.to_string())
}

fn entry() -> Result<Entry> {
    Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(keychain)
}

fn load() -> Result<Option<Connection>> {
    match entry()?.get_password() {
        Ok(json) => serde_json::from_str(&json).map(Some).map_err(|e| AppError::new("keychain", format!("The Sprocket connection is unreadable: {e}"))),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(keychain(e)),
    }
}

pub(crate) fn connection() -> Result<Connection> {
    load()?.ok_or_else(|| AppError::new("sprocketAuth", "Not signed in to Sprocket: see Settings › Accounts"))
}

fn is_this_computer(url: &Url) -> bool {
    matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]" | "::1"))
}

/// `127.0.0.1:47821` or a full URL, as `http://127.0.0.1:47821` (no trailing slash).
fn normalize_address(input: &str) -> Result<Url> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(error("Enter Sprocket's address, as shown in Sprocket › Integrations"));
    }
    let with_scheme = if trimmed.contains("://") { trimmed.to_string() } else { format!("http://{trimmed}") };
    let url = Url::parse(&with_scheme).map_err(|_| error("This doesn't look like an address"))?;
    match url.scheme() {
        "https" => {}
        "http" if is_this_computer(&url) => {}
        "http" => return Err(error("Use https, unless Sprocket runs on this computer")),
        _ => return Err(error("This doesn't look like an address")),
    }
    if url.host_str().is_none() {
        return Err(error("This doesn't look like an address"));
    }
    Ok(url)
}

/// Sprocket's own token, when it runs on this computer under the same Windows user.
fn local_token() -> Option<String> {
    Entry::new(SPROCKET_SERVICE, SPROCKET_USER).ok()?.get_password().ok()
}

pub(crate) async fn send(http: &reqwest::Client, conn: &Connection, method: Method, path: &str, body: Option<Value>) -> Result<Value> {
    let mut request = http.request(method, format!("{}{path}", conn.address)).bearer_auth(&conn.token);
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await.map_err(|e| {
        if e.is_connect() || e.is_timeout() { error("Sprocket doesn't answer. Is it running?") } else { error(e.to_string()) }
    })?;
    let status = response.status();
    let value: Value = response.json().await.unwrap_or(Value::Null);
    if status.is_success() {
        return Ok(value);
    }
    let said = value["error"].as_str().map(str::to_string);
    Err(match status {
        StatusCode::UNAUTHORIZED => AppError::new("sprocketAuth", "Sprocket refused the token: sign in again in Settings › Accounts"),
        StatusCode::NOT_FOUND if said.is_none() => error("This Sprocket doesn't know this call: update Sprocket"),
        StatusCode::NOT_FOUND | StatusCode::CONFLICT | StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY | StatusCode::TOO_MANY_REQUESTS => {
            error(said.unwrap_or_else(|| format!("Sprocket answered {status}")))
        }
        _ => error(format!("Sprocket answered {status}{}", said.map(|s| format!(": {s}")).unwrap_or_default())),
    })
}

async fn session_of(http: &reqwest::Client, conn: &Connection) -> SprocketSession {
    match send(http, conn, Method::GET, "/v1/health", None).await {
        Ok(health) => SprocketSession {
            address: conn.address.clone(),
            reachable: true,
            version: health["version"].as_str().map(str::to_string),
            agents_ready: health["host"]["state"] == "ready",
            message: None,
        },
        Err(e) => SprocketSession { address: conn.address.clone(), reachable: false, version: None, agents_ready: false, message: Some(e.message) },
    }
}

/// The connection to use for an address, checked with Sprocket. Without a token, Sprocket's own is used when it runs
/// on this computer.
async fn check(http: &reqwest::Client, address: &str, token: Option<String>) -> Result<(Connection, SprocketSession)> {
    let url = normalize_address(address)?;
    let token = match token.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()) {
        Some(token) => token,
        None if is_this_computer(&url) => local_token()
            .ok_or_else(|| error("Sprocket's token wasn't found on this computer. Copy it from Sprocket › Integrations and paste it here."))?,
        None => return Err(error("Paste the token from Sprocket › Integrations")),
    };
    let conn = Connection { address: url.as_str().trim_end_matches('/').to_string(), token };
    let session = session_of(http, &conn).await;
    if !session.reachable {
        return Err(error(session.message.unwrap_or_else(|| "Sprocket doesn't answer".into())));
    }
    Ok((conn, session))
}

/// Checks the address and token with Sprocket, then keeps them in Credential Manager.
#[tauri::command]
pub async fn sprocket_sign_in(http: tauri::State<'_, SprocketHttp>, address: String, token: Option<String>) -> Result<SprocketSession> {
    let (conn, session) = check(&http, &address, token).await?;
    let json = serde_json::to_string(&conn).map_err(keychain)?;
    entry()?.set_password(&json).map_err(keychain)?;
    Ok(session)
}

/// The connection, checked with Sprocket; None when not signed in.
#[tauri::command]
pub async fn sprocket_session(http: tauri::State<'_, SprocketHttp>) -> Result<Option<SprocketSession>> {
    match load()? {
        Some(conn) => Ok(Some(session_of(&http, &conn).await)),
        None => Ok(None),
    }
}

#[tauri::command]
pub fn sprocket_sign_out() -> Result<()> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(keychain(e)),
    }
}

/// The workflows Sprocket offers for pull requests: `[{ id, name, description }]`.
#[tauri::command]
pub async fn sprocket_workflows(http: tauri::State<'_, SprocketHttp>) -> Result<Value> {
    let workflows = send(&http, &connection()?, Method::GET, "/v1/workflows?for=pr", None).await?;
    Ok(workflows["workflows"].clone())
}

fn query_value(value: &str) -> Result<String> {
    let url = Url::parse_with_params("http://x/", &[("v", value)]).map_err(|e| error(e.to_string()))?;
    Ok(url.query().unwrap_or_default().trim_start_matches("v=").to_string())
}

/// The pull request's runs, newest first, as Sprocket describes them (lists carry `findingCount`, not the findings).
#[tauri::command]
pub async fn sprocket_runs(http: tauri::State<'_, SprocketHttp>, db: tauri::State<'_, Db>, connector: String, repo: String, number: u64) -> Result<Value> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    let path = format!("/v1/runs?pr={}", query_value(&sprocket_key(&connector, &repo, number))?);
    send(&http, &connection()?, Method::GET, &path, None).await
}

/// Whether a run is going on the pull request (a review or a fix, working or waiting for an approval), as Sprocket says
/// now: what the interface read a moment ago doesn't count. Any state that isn't known to be an end counts as going.
pub(crate) async fn run_going(http: &reqwest::Client, connector: &Connector, repo: &str, number: u64) -> Result<bool> {
    let path = format!("/v1/runs?pr={}", query_value(&sprocket_key(connector, repo, number))?);
    let runs = send(http, &connection()?, Method::GET, &path, None).await?;
    let list = runs.as_array().ok_or_else(|| error("Sprocket's list of runs can't be read"))?;
    Ok(list.iter().any(|run| !run_ended(run["state"].as_str())))
}

/// The states in which Sprocket leaves a run that has ended
fn run_ended(state: Option<&str>) -> bool {
    matches!(state, Some("passed" | "failed" | "cancelled" | "interrupted"))
}

/// Sprocket's ids: hexadecimal
fn valid_id(id: &str, what: &str) -> Result<()> {
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AppError::invalid(format!("Invalid {what}")));
    }
    Ok(())
}

/// What a run's reviewing steps reported.
#[tauri::command]
pub async fn sprocket_findings(http: tauri::State<'_, SprocketHttp>, run_id: String) -> Result<Value> {
    valid_id(&run_id, "run")?;
    let found = send(&http, &connection()?, Method::GET, &format!("/v1/runs/{run_id}/findings"), None).await?;
    Ok(found["findings"].clone())
}

/// Stops a run (its agents stop where they are), or closes a failed one.
#[tauri::command]
pub async fn sprocket_cancel_run(http: tauri::State<'_, SprocketHttp>, run_id: String, by: String) -> Result<()> {
    valid_id(&run_id, "run")?;
    let path = format!("/v1/runs/{run_id}/cancel?by={}", query_value(&by)?);
    send(&http, &connection()?, Method::POST, &path, None).await.map(drop)
}

/// Brings Sprocket's window up on the run.
#[tauri::command]
pub async fn sprocket_show_run(http: tauri::State<'_, SprocketHttp>, run_id: String) -> Result<()> {
    valid_id(&run_id, "run")?;
    send(&http, &connection()?, Method::POST, &format!("/v1/runs/{run_id}/show"), None).await.map(drop)
}

/// The pull request as Sprocket takes it.
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub(crate) connector: String,
    pub(crate) repo: String,
    pub(crate) number: u64,
    pub(crate) title: String,
    pub(crate) head_sha: String,
    pub(crate) base_ref: String,
}

/// Characters that hide or reorder text, which Sprocket refuses in a title: replaced by a space.
pub(crate) fn hidden(c: char) -> bool {
    c.is_control() || matches!(c, '\u{00AD}' | '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
}

pub(crate) fn clean_title(title: &str) -> String {
    let plain: String = title.chars().map(|c| if hidden(c) { ' ' } else { c }).collect();
    let words: Vec<&str> = plain.split_whitespace().collect();
    let joined = words.join(" ");
    let short: String = joined.chars().take(500).collect();
    if short.is_empty() { "(no title)".into() } else { short }
}

/// How Sprocket finds a pull request's runs: `owner/name#412` on github.com, as before connectors; `<host>/<path>#412`
/// on any other host, so the same path on two hosts can't be taken for one another. In lower case.
pub fn sprocket_key(connector: &Connector, repo: &str, number: u64) -> String {
    if connector.is_github_com() {
        format!("{}#{number}", repo.to_ascii_lowercase())
    } else {
        format!("{}/{}#{number}", connector.authority(), repo.to_ascii_lowercase())
    }
}

impl PullRequest {
    /// As Sprocket takes it, at the commit the checkout is at. On github.com it is what Sprocket always took; elsewhere
    /// it also says the host and the kind (GitHub or GitLab), which an older Sprocket refuses rather than misreads.
    pub(crate) fn json(&self, connector: &Connector, checkout: &Checkout) -> Result<Value> {
        let mut v = json!({
            "repo": self.repo,
            "number": self.number,
            "title": clean_title(&self.title),
            "url": connector.pr_url(&self.repo, self.number),
            "headSha": checkout.head_sha,
            "baseRef": self.base_ref,
        });
        if !connector.is_github_com() {
            v["host"] = json!(connector.authority());
            v["kind"] = json!(connector.kind.as_str());
        }
        Ok(v)
    }

    /// Its connector, and its checkout made or moved
    pub(crate) async fn checkout(&self, db: &Db, busy: bool) -> Result<(Connector, Checkout)> {
        let connector = connector_for(db, &self.connector, &self.repo, self.number)?;
        let checkout = checkout_for(db, &connector, &self.repo, self.number, &self.head_sha, &self.base_ref, busy).await?;
        Ok((connector, checkout))
    }
}

/// A workflow's or an agent type's id: what Sprocket names its files with
pub(crate) fn valid_name(name: &str, what: &str) -> Result<()> {
    if name.is_empty() || name.len() > 100 || !name.chars().all(|c| c.is_ascii_alphanumeric() || "-_".contains(c)) {
        return Err(AppError::invalid(format!("Invalid {what}")));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartReview {
    workflow: String,
    pull_request: PullRequest,
    started_by: String,
    /// A review runs already: its checkout stays where it is
    busy: bool,
}

/// Makes or moves the pull request's checkout, then starts a review workflow on it.
#[tauri::command]
pub async fn sprocket_start_review(
    http: tauri::State<'_, SprocketHttp>,
    db: tauri::State<'_, Db>,
    working: tauri::State<'_, crate::fix::Working>,
    review: StartReview,
) -> Result<Value> {
    valid_name(&review.workflow, "workflow")?;
    let conn = connection()?;
    // A fix that wasn't pushed or discarded is in the checkout: a review would read it as the pull request's code.
    // Looked at and started in one step, so a fix can't start in between
    let pr = &review.pull_request;
    let waiting = connector_for(&db, &pr.connector, &pr.repo, pr.number)?;
    let key = pr_key(&waiting, &pr.repo, pr.number);
    let _one_at_a_time = working.claim(&key)?;
    if db.fix(&key)?.is_some_and(|f| f.pushed_sha.is_none()) {
        return Err(AppError::new("fixPending", "A fix is going or waiting on this pull request: push or discard it first"));
    }
    let (connector, checkout) = review.pull_request.checkout(&db, review.busy).await?;
    let body = json!({
        "workflow": review.workflow,
        "pullRequest": review.pull_request.json(&connector, &checkout)?,
        "folder": checkout.folder,
        "startedBy": format!("{SENDER}: {}", review.started_by.trim()),
    });
    let run = send(&http, &conn, Method::POST, "/v1/runs", Some(body)).await?;
    crate::status::started(&db, &key, &run, "review");
    Ok(run)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    /// What it is about, kept with the pull request so the answer is found again: `finding:12`, `thread:<id>`,
    /// `file:<path>`, `line:<path>:<n>`
    item: String,
    agent_type: String,
    context: String,
    question: String,
    pull_request: PullRequest,
    /// The reviewer's own job, to ask it in a copy of its session
    #[serde(default)]
    from_job: Option<String>,
    asked_by: String,
}

fn clip(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.to_string();
    }
    let mut short: String = text.chars().take(most.saturating_sub(20)).collect();
    short.push_str("\n… (cut)");
    short
}

/// Asks an agent about an item of the pull request, read-only, outside any run; the question is kept with the item.
#[tauri::command]
pub async fn sprocket_ask(http: tauri::State<'_, SprocketHttp>, db: tauri::State<'_, Db>, ask: Ask) -> Result<Value> {
    crate::db::check_item(&ask.item)?;
    let question = ask.question.trim();
    if question.is_empty() || question.chars().count() > MAX_QUESTION {
        return Err(AppError::invalid(format!("A question has 1 to {MAX_QUESTION} characters")));
    }
    if let Some(job) = &ask.from_job {
        valid_id(job, "step")?;
    }
    valid_name(&ask.agent_type, "agent type")?;
    let conn = connection()?;
    // A question never moves the checkout: another agent may be reading it. It is made when there is none yet.
    let (connector, checkout) = ask.pull_request.checkout(&db, true).await?;
    let mut context = ask.context.clone();
    if checkout.stale {
        context = format!(
            "The checkout is at {}, an older commit than the pull request's head {}: the diff quoted below is the head's.\n\n{context}",
            checkout.head_sha, ask.pull_request.head_sha
        );
    }
    let body = json!({
        "agentType": ask.agent_type,
        "folder": checkout.folder,
        "context": clip(&context, MAX_CONTEXT),
        "question": question,
        "pullRequest": ask.pull_request.json(&connector, &checkout)?,
        "fromJob": ask.from_job,
        "askedBy": format!("{SENDER}: {}", ask.asked_by.trim()),
    });
    let view = send(&http, &conn, Method::POST, "/v1/questions", Some(body)).await?;
    let id = view["id"].as_str().ok_or_else(|| error("Sprocket didn't say which question it is"))?;
    db.set_question(&pr_key(&connector, &ask.pull_request.repo, ask.pull_request.number), &ask.item, id)?;
    Ok(view)
}

/// The question and its turns, the last answer growing while the agent writes.
#[tauri::command]
pub async fn sprocket_question(http: tauri::State<'_, SprocketHttp>, id: String) -> Result<Value> {
    valid_id(&id, "question")?;
    send(&http, &connection()?, Method::GET, &format!("/v1/questions/{id}"), None).await
}

/// Another question in the same session, once the last answer is in.
#[tauri::command]
pub async fn sprocket_follow_up(http: tauri::State<'_, SprocketHttp>, id: String, question: String) -> Result<Value> {
    valid_id(&id, "question")?;
    let question = question.trim();
    if question.is_empty() || question.chars().count() > MAX_QUESTION {
        return Err(AppError::invalid(format!("A question has 1 to {MAX_QUESTION} characters")));
    }
    send(&http, &connection()?, Method::POST, &format!("/v1/questions/{id}/follow-ups"), Some(json!({ "question": question }))).await
}

#[tauri::command]
pub async fn sprocket_cancel_question(http: tauri::State<'_, SprocketHttp>, id: String) -> Result<Value> {
    valid_id(&id, "question")?;
    send(&http, &connection()?, Method::POST, &format!("/v1/questions/{id}/cancel"), None).await
}

/// What agents on pull requests wait for a decision on, and what is held for undo: Sprocket's pending approvals that
/// belong to a pull request's run, oldest first.
#[tauri::command]
pub async fn sprocket_approvals(http: tauri::State<'_, SprocketHttp>) -> Result<Value> {
    let all = send(&http, &connection()?, Method::GET, "/v1/approvals", None).await?;
    let mine: Vec<Value> = all["approvals"].as_array().cloned().unwrap_or_default().into_iter().filter(|a| a["prKey"].is_string()).collect();
    Ok(Value::Array(mine))
}

/// Allows or denies what an agent asked. Always `once`: Sprocket never remembers an answer on a pull request, which is
/// someone else's code. With `undo_seconds` the decision is held that long, and `sprocket_undo_approval` takes it back.
#[tauri::command]
pub async fn sprocket_decide_approval(
    http: tauri::State<'_, SprocketHttp>,
    id: String,
    allow: bool,
    by: String,
    undo_seconds: Option<u32>,
) -> Result<Value> {
    valid_id(&id, "approval")?;
    let mut body = json!({ "decision": if allow { "approve" } else { "reject" }, "by": format!("{SENDER}: {by}"), "scope": "once" });
    if let Some(seconds) = undo_seconds {
        body["undoSeconds"] = json!(seconds.clamp(1, 30));
    }
    send(&http, &connection()?, Method::POST, &format!("/v1/approvals/{id}"), Some(body)).await
}

/// Takes back a decision still held.
#[tauri::command]
pub async fn sprocket_undo_approval(http: tauri::State<'_, SprocketHttp>, id: String, by: String) -> Result<Value> {
    valid_id(&id, "approval")?;
    let path = format!("/v1/approvals/{id}/undo?by={}", query_value(&format!("{SENDER}: {by}"))?);
    send(&http, &connection()?, Method::POST, &path, None).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forge::Kind;

    #[test]
    fn accepts_this_computer_over_http_and_anything_else_over_https() {
        let ok = |s: &str| normalize_address(s).unwrap().as_str().trim_end_matches('/').to_string();
        assert_eq!(ok("127.0.0.1:47821"), "http://127.0.0.1:47821");
        assert_eq!(ok(" http://localhost:47821/ "), "http://localhost:47821");
        assert_eq!(ok("https://sprocket.example.internal"), "https://sprocket.example.internal");
        assert!(normalize_address("http://sprocket.example.internal").is_err());
        assert!(normalize_address("ftp://127.0.0.1").is_err());
        assert!(normalize_address("").is_err());
    }

    #[test]
    fn sends_the_pull_request_as_sprocket_checks_it() {
        let pr = PullRequest {
            connector: "c1".into(),
            repo: "Acme/Shop".into(),
            number: 412,
            title: "Pin\u{202E} the\ndigest\u{200B}".into(),
            head_sha: "a".repeat(40),
            base_ref: "main".into(),
        };
        let at = Checkout { folder: "C:\\x".into(), head_sha: "b".repeat(40), stale: true };
        let github = Connector { id: "c1".into(), kind: Kind::Github, name: "GitHub".into(), web: "https://github.com".into(), login: "luc".into() };
        let v = pr.json(&github, &at).unwrap();
        assert_eq!(v["title"], "Pin the digest");
        assert_eq!(v["url"], "https://github.com/Acme/Shop/pull/412");
        // The commit the agents read
        assert_eq!(v["headSha"], "b".repeat(40));
        // As an older Sprocket takes it: no host, no kind
        assert!(v.get("host").is_none() && v.get("kind").is_none());
        assert_eq!(query_value(&sprocket_key(&github, &pr.repo, pr.number)).unwrap(), "acme%2Fshop%23412");

        let lab = Connector { id: "c2".into(), kind: Kind::Gitlab, name: "Work".into(), web: "https://git.acme.net/gitlab".into(), login: "luc".into() };
        let mr = PullRequest { connector: "c2".into(), repo: "Team/Infra/Charts".into(), number: 12, title: "Bump".into(), head_sha: "a".repeat(40), base_ref: "main".into() };
        let v = mr.json(&lab, &at).unwrap();
        assert_eq!(v["url"], "https://git.acme.net/gitlab/Team/Infra/Charts/-/merge_requests/12");
        assert_eq!((v["host"].as_str(), v["kind"].as_str()), (Some("git.acme.net"), Some("gitlab")));
        assert_eq!(sprocket_key(&lab, &mr.repo, 12), "git.acme.net/team/infra/charts#12");
        let port = Connector { web: "https://gitlab.acme.net:8443".into(), ..lab };
        assert_eq!(sprocket_key(&port, "a/b", 3), "gitlab.acme.net:8443/a/b#3");

        // Only a state known to be an end is one: a run in a state this app has never heard of is still going
        assert!(["passed", "failed", "cancelled", "interrupted"].iter().all(|s| run_ended(Some(s))));
        assert!(![Some("running"), Some("waiting"), Some("queued"), Some("paused"), None].iter().any(|s| run_ended(*s)));
        assert!(valid_name("review-a-pull-request", "workflow").is_ok());
        assert!(valid_name("../x", "workflow").is_err());
        assert_eq!(clean_title(" \u{0007} "), "(no title)");
    }

    #[test]
    fn cuts_a_long_context_and_takes_only_plain_ids() {
        let long = "x".repeat(MAX_CONTEXT + 10);
        assert!(clip(&long, MAX_CONTEXT).chars().count() <= MAX_CONTEXT);
        assert_eq!(clip("short", 10), "short");
        assert!(valid_id("0f3a", "run").is_ok());
        for bad in ["", "../x", "a b", "a?b"] {
            assert!(valid_id(bad, "run").is_err(), "{bad}");
        }
    }
}
