//! Reviewers: who can be asked on a repository, finding a person on the host, and asking them for a review.
//!
//! - GitHub: the repository's assignees are who can be asked (people with write access); a request is a POST of logins,
//!   which GitHub refuses whole when one of them can't be asked, so the author is left out here.
//! - GitLab: the project's members; a request sets the merge request's `reviewer_ids`, which replaces the list, so the
//!   reviewers already there are kept. GitLab Free keeps one reviewer: what comes back says who it kept.

use reqwest::Method;
use serde::Serialize;
use serde_json::{Value, json};

use crate::db::Db;
use crate::error::{AppError, Result};
use crate::forge::{Api, Cache, Kind, check_repo, connector_for, token_of};

/// Pages of 100 people read at most on GitHub
const MAX_PAGES: usize = 5;
/// People a search gives back
const FOUND: usize = 8;
/// People asked in one request
const AT_ONCE: usize = 30;

#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub login: String,
    pub name: Option<String>,
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

/// A login as hosts make them: letters, digits and `-_.`
pub fn check_login(login: &str) -> Result<()> {
    let ok = !login.is_empty() && login.len() <= 255 && !login.starts_with(['.', '-']) && login.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    if ok { Ok(()) } else { Err(AppError::invalid(format!("Not a username: {login}"))) }
}

/// People from a GitHub list (assignees, search results): logins only, no names there
fn github_people(list: &Value) -> Vec<Person> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter(|u| u["type"].as_str().is_none_or(|t| t == "User"))
        .filter_map(|u| u["login"].as_str().map(|login| Person { login: login.to_string(), name: u["name"].as_str().map(str::to_string) }))
        .collect()
}

/// People from a GitLab list (members, users): the active ones, with their names
fn gitlab_people(list: &Value) -> Vec<Person> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter(|u| u["state"].as_str().is_none_or(|s| s == "active") && u["bot"] != true)
        .filter_map(|u| u["username"].as_str().map(|login| Person { login: login.to_string(), name: u["name"].as_str().filter(|n| !n.is_empty()).map(str::to_string) }))
        .collect()
}

/// The reviewers a GitLab merge request keeps once the new ones are added: those there, then the new, once each
fn reviewer_ids(mr: &Value, added: &[u64]) -> Vec<u64> {
    let mut ids: Vec<u64> = mr["reviewers"].as_array().into_iter().flatten().filter_map(|r| r["id"].as_u64()).collect();
    for id in added {
        if !ids.contains(id) {
            ids.push(*id);
        }
    }
    ids
}

fn sorted(mut people: Vec<Person>) -> Vec<Person> {
    people.sort_by_key(|p| p.login.to_lowercase());
    people.dedup_by(|a, b| a.login.eq_ignore_ascii_case(&b.login));
    people
}

fn gitlab_mr(repo: &str, number: u64) -> String {
    format!("/projects/{}/merge_requests/{number}", repo.replace('/', "%2F"))
}

fn connector_of(db: &Db, id: &str) -> Result<crate::forge::Connector> {
    db.connector(id)?.ok_or_else(|| AppError::new("notFound", "This connector was removed"))
}

/// Who can be asked for a review on the repository.
#[tauri::command]
pub async fn repo_people(http: tauri::State<'_, reqwest::Client>, cache: tauri::State<'_, Cache>, db: tauri::State<'_, Db>, connector: String, repo: String) -> Result<Vec<Person>> {
    let connector = connector_of(&db, &connector)?;
    check_repo(connector.kind, &repo)?;
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    let people = match connector.kind {
        Kind::Github => {
            let mut all = Vec::new();
            for page in 1..=MAX_PAGES {
                let batch = github_people(&api.get(&format!("/repos/{repo}/assignees?per_page=100&page={page}")).await?.body);
                let done = batch.len() < 100;
                all.extend(batch);
                if done {
                    break;
                }
            }
            all
        }
        Kind::Gitlab => {
            let members = crate::gitlab::all_pages(&api, &format!("/projects/{}/members/all", repo.replace('/', "%2F"))).await?;
            gitlab_people(&Value::Array(members))
        }
    };
    Ok(sorted(people))
}

/// A person on the host, by username or name: the username itself first when it exists.
#[tauri::command]
pub async fn people_find(http: tauri::State<'_, reqwest::Client>, cache: tauri::State<'_, Cache>, db: tauri::State<'_, Db>, connector: String, query: String) -> Result<Vec<Person>> {
    let connector = connector_of(&db, &connector)?;
    let query = query.trim().trim_start_matches('@').to_string();
    if query.is_empty() || query.len() > 100 {
        return Ok(Vec::new());
    }
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    let mut found = Vec::new();
    match connector.kind {
        Kind::Github => {
            if check_login(&query).is_ok()
                && let Ok(user) = api.get(&format!("/users/{query}")).await
            {
                found.extend(github_people(&Value::Array(vec![user.body])));
            }
            let url = reqwest::Url::parse_with_params("http://x/search/users", &[("q", query.as_str()), ("per_page", "8")]).map_err(|e| AppError::invalid(e.to_string()))?;
            let search = api.get(&format!("/search/users?{}", url.query().unwrap_or_default())).await?.body;
            found.extend(github_people(&search["items"]));
        }
        Kind::Gitlab => {
            let url = reqwest::Url::parse_with_params("http://x/users", &[("search", query.as_str()), ("per_page", "8"), ("active", "true")]).map_err(|e| AppError::invalid(e.to_string()))?;
            found.extend(gitlab_people(&api.get(&format!("/users?{}", url.query().unwrap_or_default())).await?.body));
        }
    }
    // The exact username first, then the others once each
    let mut out: Vec<Person> = Vec::new();
    for p in found {
        if !out.iter().any(|o| o.login.eq_ignore_ascii_case(&p.login)) {
            out.push(p);
        }
    }
    out.truncate(FOUND);
    Ok(out)
}

/// Asks these people for a review of the pull request, at once on its host; its author is left out. Gives back who
/// the host now asks, by login.
#[tauri::command]
pub async fn pr_request_reviewers(
    http: tauri::State<'_, reqwest::Client>,
    cache: tauri::State<'_, Cache>,
    db: tauri::State<'_, Db>,
    connector: String,
    repo: String,
    number: u64,
    logins: Vec<String>,
) -> Result<Vec<String>> {
    let connector = connector_for(&db, &connector, &repo, number)?;
    if logins.is_empty() || logins.len() > AT_ONCE {
        return Err(AppError::invalid(format!("Ask between 1 and {AT_ONCE} people at once")));
    }
    for login in &logins {
        check_login(login)?;
    }
    let token = token_of(&connector.id)?;
    let api = Api { http: &http, cache: &cache, connector: &connector, token: &token };
    match connector.kind {
        Kind::Github => {
            let pr = api.get_fresh(&format!("/repos/{repo}/pulls/{number}")).await?.body;
            let author = text(&pr["user"]["login"]);
            let asked: Vec<&String> = logins.iter().filter(|l| !l.eq_ignore_ascii_case(&author)).collect();
            if asked.is_empty() {
                return Err(AppError::invalid("The author can't review their own pull request"));
            }
            let url = format!("{}/repos/{repo}/pulls/{number}/requested_reviewers", connector.api());
            let after = api.send(Method::POST, &url, Some(&json!({ "reviewers": asked }))).await?.body;
            Ok(github_people(&after["requested_reviewers"]).into_iter().map(|p| p.login).collect())
        }
        Kind::Gitlab => {
            let mr = api.get_fresh(&gitlab_mr(&repo, number)).await?.body;
            let author = text(&mr["author"]["username"]);
            let mut ids = Vec::new();
            for login in logins.iter().filter(|l| !l.eq_ignore_ascii_case(&author)) {
                let url = reqwest::Url::parse_with_params("http://x/users", &[("username", login.as_str())]).map_err(|e| AppError::invalid(e.to_string()))?;
                let found = api.get(&format!("/users?{}", url.query().unwrap_or_default())).await?.body;
                let id = found[0]["id"].as_u64().ok_or_else(|| AppError::new("forge", format!("GitLab has no user {login}")))?;
                ids.push(id);
            }
            if ids.is_empty() {
                return Err(AppError::invalid("The author can't review their own merge request"));
            }
            let url = format!("{}{}", connector.api(), gitlab_mr(&repo, number));
            let after = api.send(Method::PUT, &url, Some(&json!({ "reviewer_ids": reviewer_ids(&mr, &ids) }))).await?.body;
            Ok(gitlab_people(&after["reviewers"]).into_iter().map(|p| p.login).collect())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_people_from_github_and_gitlab() {
        let gh = json!([{ "login": "ana", "type": "User" }, { "login": "ci-bot", "type": "Bot" }, { "login": "bo", "name": "Bo Lind" }]);
        assert_eq!(github_people(&gh), vec![Person { login: "ana".into(), name: None }, Person { login: "bo".into(), name: Some("Bo Lind".into()) }]);
        let gl = json!([
            { "username": "luc", "name": "Luc", "state": "active" },
            { "username": "old", "name": "Old", "state": "blocked" },
            { "username": "bot", "name": "Bot", "state": "active", "bot": true },
            { "username": "kim", "name": "", "state": "active" },
        ]);
        assert_eq!(gitlab_people(&gl), vec![Person { login: "luc".into(), name: Some("Luc".into()) }, Person { login: "kim".into(), name: None }]);
    }

    #[test]
    fn keeps_the_reviewers_a_merge_request_has() {
        let mr = json!({ "reviewers": [{ "id": 4 }, { "id": 9 }] });
        assert_eq!(reviewer_ids(&mr, &[9, 12]), vec![4, 9, 12]);
        assert_eq!(reviewer_ids(&json!({}), &[3]), vec![3]);
    }

    #[test]
    fn takes_plain_usernames_only() {
        assert!(check_login("ana-b").is_ok());
        assert!(check_login("first.last_2").is_ok());
        for bad in ["", "-ana", "a b", "../x", "ana?x=1", "a/b"] {
            assert!(check_login(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn sorts_people_once_each() {
        let p = |l: &str| Person { login: l.into(), name: None };
        assert_eq!(sorted(vec![p("bo"), p("Ana"), p("ana")]).iter().map(|p| p.login.as_str()).collect::<Vec<_>>(), vec!["Ana", "bo"]);
    }
}
