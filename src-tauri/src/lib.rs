#![recursion_limit = "256"]

mod branch;
mod carry_over;
mod checkout;
mod db;
mod error;
mod fix;
mod forge;
mod github;
mod gitlab;
mod review;
mod reviewers;
mod sprocket;
mod status;

use tauri::Manager;

/// How long the hidden window waits for its page before showing anyway.
const SHOW_WINDOW_AFTER: std::time::Duration = std::time::Duration::from_secs(3);

/// The window starts hidden (see tauri.conf.json) and is shown once its page has loaded, so the first thing on screen
/// is the loader in index.html rather than an empty white window. If the page never reports being loaded, the window
/// shows after `SHOW_WINDOW_AFTER` all the same.
fn show_window_when_ready(app: &tauri::App) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let late = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SHOW_WINDOW_AFTER);
        let _ = late.show();
    });
    let background = match window.theme() {
        Ok(tauri::Theme::Dark) => tauri::window::Color(25, 25, 25, 255),
        _ => tauri::window::Color(255, 255, 255, 255),
    };
    // A cosmetic touch: the app works the same without it
    let _ = window.set_background_color(Some(background));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // Updates from the releases on GitHub, checked against the public key in tauri.conf.json before they run
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(forge::build_http_client())
        .manage(forge::Cache::default())
        .manage(review::Sending::default())
        .manage(sprocket::SprocketHttp::new())
        .manage(fix::Working::default())
        .invoke_handler(tauri::generate_handler![
            forge::connectors_list,
            forge::connector_add,
            forge::connector_set_token,
            forge::connector_remove,
            forge::pr_list,
            forge::pr_checks,
            forge::pr_detail,
            forge::pr_files,
            branch::pr_behind,
            branch::pr_update_branch,
            status::local_statuses,
            status::set_local_status,
            status::runs_refresh,
            reviewers::repo_people,
            reviewers::people_find,
            reviewers::pr_request_reviewers,
            review::drafts_list,
            review::draft_add,
            review::draft_update,
            review::draft_remove,
            review::review_submit,
            review::review_check_sent,
            review::thread_reply,
            review::thread_resolve,
            review::pr_comment,
            checkout::repos_list,
            checkout::repo_link,
            checkout::repo_unlink,
            db::item_questions,
            db::item_question_forget,
            db::viewed_files,
            db::set_viewed,
            db::dismissed_findings,
            db::dismiss_finding,
            db::settings,
            db::set_setting,
            sprocket::sprocket_sign_in,
            sprocket::sprocket_session,
            sprocket::sprocket_sign_out,
            sprocket::sprocket_workflows,
            sprocket::sprocket_runs,
            sprocket::sprocket_findings,
            sprocket::sprocket_start_review,
            sprocket::sprocket_cancel_run,
            sprocket::sprocket_show_run,
            sprocket::sprocket_ask,
            sprocket::sprocket_question,
            sprocket::sprocket_follow_up,
            sprocket::sprocket_cancel_question,
            sprocket::sprocket_approvals,
            sprocket::sprocket_decide_approval,
            sprocket::sprocket_undo_approval,
            fix::fix_get,
            fix::fix_start,
            fix::fix_change,
            fix::fix_pushed_change,
            fix::fix_push,
            fix::fix_discard,
            fix::fix_close,
        ])
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())?;
            }
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            // git never runs a repository's hooks from here: it is told they are in this folder, kept empty
            checkout::set_no_hooks(dir.join("no-hooks"));
            let path = dir.join("leafdiff.db");
            // What Difflet kept, the first time LeafDiff starts
            let carried = carry_over::database(&dir, &path);
            let db = db::Db::open(&path).map_err(|e| e.message)?;
            if carried {
                carry_over::tokens(&db);
            }
            app.manage(db);
            show_window_when_ready(app);
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                let _ = webview.window().show();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
