mod compatibility;
mod storage;
#[cfg(windows)]
mod plugin_index;
#[cfg(windows)]
mod plugin_tdb;
mod gallery;
mod extension_files;
mod lan_sync;
mod lan_discovery;
mod local_network;
mod background;
#[cfg(target_os="android")]
mod model_stream;
#[cfg(any(target_os="android",all(test,windows)))]
mod media_queue;
mod updates;
use tauri::{Manager, State};
#[tauri::command]
fn tipsy_runtime_info(app: tauri::AppHandle, host: State<'_, compatibility::CompatibilityHost>) -> serde_json::Value {
    let mut info = serde_json::json!({ "compatibilityOrigin": host.origin, "triviumIndex": cfg!(windows), "triviumDatabase": cfg!(windows), "appUpdates": cfg!(any(target_os = "android", all(target_os = "windows", target_arch = "x86_64"))) });
    #[cfg(target_os = "android")]
    if let Ok(directory) = app.path().data_dir() {
        let path = directory.join("tipsy-renderer-exit.json");
        if std::fs::metadata(&path).is_ok_and(|meta| meta.len() <= 4096) {
            if let Ok(bytes) = std::fs::read(path) {
                if let Ok(record) = serde_json::from_slice::<serde_json::Value>(&bytes) { info["rendererExit"] = record; }
            }
        }
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
    info
}
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(updates::plugin())
        .plugin(local_network::plugin())
        .plugin(background::plugin())
        .setup(|app| {
            #[cfg(target_os="android")]
            if model_stream::clean(app.handle()).is_err() { eprintln!("无法清理生成缓冲"); }
            let directory = app.path().app_data_dir()?;
            std::fs::create_dir_all(&directory)?;
            #[cfg(target_os="android")]
            app.manage(std::sync::Arc::new(media_queue::Queue::open(directory.join("background-media"))?));
            app.manage(storage::KvState::open(&directory.join("tipsy-isle.sqlite"))?);
            #[cfg(windows)]
            app.manage(std::sync::Arc::new(plugin_index::Indexes::new(directory.join("plugin-indexes"))));
            #[cfg(windows)]
            app.manage(std::sync::Arc::new(plugin_tdb::Databases::new(directory.join("plugin-databases"))));
            app.manage(lan_sync::LanHost::default());
            app.manage(compatibility::start(app.handle().clone())?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(windows)] plugin_tdb::tipsy_tdb_hook_answer,
            #[cfg(windows)] plugin_tdb::tipsy_tdb_request,
            #[cfg(windows)] plugin_tdb::tipsy_tdb_cancel,
            #[cfg(windows)] plugin_index::tipsy_index_run,
            #[cfg(windows)] plugin_index::tipsy_index_cancel,
            local_network::tipsy_local_network_permission,
            background::tipsy_generation_control,
            #[cfg(target_os="android")] model_stream::tipsy_stream_start,
            #[cfg(target_os="android")] model_stream::tipsy_stream_read,
            #[cfg(target_os="android")] model_stream::tipsy_stream_close,
            #[cfg(target_os="android")] model_stream::tipsy_stream_draft,
            #[cfg(target_os="android")] media_queue::tipsy_media_stage,
            #[cfg(target_os="android")] media_queue::tipsy_media_submit,
            #[cfg(target_os="android")] media_queue::tipsy_media_manifest,
            #[cfg(target_os="android")] media_queue::tipsy_media_result,
            #[cfg(target_os="android")] media_queue::tipsy_media_control,
            storage::tipsy_kv_get, storage::tipsy_kv_set_many, tipsy_runtime_info, gallery::tipsy_gallery_write, gallery::tipsy_gallery_remove, extension_files::tipsy_extension_files, lan_sync::tipsy_lan_control, updates::tipsy_update_check, updates::tipsy_update_download, updates::tipsy_update_install
        ])
        .run(tauri::generate_context!())
        .expect("error while running TipsyIsle application");
}
