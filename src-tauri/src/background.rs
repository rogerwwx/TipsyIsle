#[cfg(target_os = "android")]
use tauri::Manager;
use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Runtime,
};
#[cfg(target_os = "android")]
struct Background<R: Runtime>(tauri::plugin::PluginHandle<R>);

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("tipsy-generation")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _app.manage(Background(_api.register_android_plugin(
                "com.xiaoleng.tipsyisle",
                "GenerationControl",
            )?));
            Ok(())
        })
        .build()
}

#[tauri::command]
pub async fn tipsy_generation_control(
    _app: AppHandle,
    action: String,
    key: Option<String>,
    value: Option<u32>,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    {
        dispatch(&_app, &action, key.as_deref(), value, None).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (action, key, value);
        Ok(serde_json::Value::Null)
    }
}

#[cfg(target_os = "android")]
pub async fn control(
    app: &AppHandle,
    action: &str,
    key: Option<&str>,
) -> Result<serde_json::Value, String> {
    dispatch(app, action, key, None, None).await
}

#[cfg(target_os = "android")]
async fn dispatch(app: &AppHandle, action: &str, key: Option<&str>, value: Option<u32>, total: Option<u32>) -> Result<serde_json::Value, String> {
    app.state::<Background<tauri::Wry>>()
        .0
        .run_mobile_plugin_async(
            "control",
            serde_json::json!({"action":action,"key":key.unwrap_or_default(),"value":value.unwrap_or_default(),"total":total.unwrap_or_default()}),
        )
        .await
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "android")]
pub async fn image_progress(app: &AppHandle, key: &str, done: u32, total: u32) {
    let _ = dispatch(app, "progress", Some(key), Some(done), Some(total)).await;
}

#[cfg(all(test, windows))]
pub async fn image_progress(_: &AppHandle, _: &str, _: u32, _: u32) {}

#[cfg(all(test, windows))]
pub async fn control(_: &AppHandle, _: &str, _: Option<&str>) -> Result<serde_json::Value, String> {
    Ok(serde_json::Value::Null)
}
