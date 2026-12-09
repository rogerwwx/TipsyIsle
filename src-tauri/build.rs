fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["tipsy_generation_control","tipsy_stream_start","tipsy_stream_read","tipsy_stream_close","tipsy_stream_draft", "tipsy_media_stage", "tipsy_media_submit", "tipsy_media_manifest", "tipsy_media_result", "tipsy_media_control", "tipsy_tdb_hook_answer", "tipsy_tdb_request", "tipsy_tdb_cancel", "tipsy_index_run", "tipsy_index_cancel", "tipsy_kv_get", "tipsy_kv_set_many", "tipsy_runtime_info", "tipsy_gallery_write", "tipsy_gallery_remove", "tipsy_extension_files", "tipsy_lan_control", "tipsy_local_network_permission", "tipsy_update_check", "tipsy_update_download", "tipsy_update_install"])
    )).expect("failed to build application capabilities");
}
