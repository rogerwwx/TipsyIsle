use tauri::{plugin::{Builder, TauriPlugin}, AppHandle, Runtime};
#[cfg(target_os = "android")]
use tauri::Manager;
#[cfg(target_os = "android")]
struct LocalNetwork<R: Runtime>(tauri::plugin::PluginHandle<R>);

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("tipsy-local-network")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _app.manage(LocalNetwork(_api.register_android_plugin("com.xiaoleng.tipsyisle", "LocalNetworkPermission")?));
            Ok(())
        })
        .build()
}

#[tauri::command]
pub async fn tipsy_local_network_permission(_app: AppHandle, request: bool) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        let permission = _app.state::<LocalNetwork<tauri::Wry>>();
        return permission.0.run_mobile_plugin_async(if request { "requestAccess" } else { "status" }, ())
            .await.map_err(|error| error.to_string());
    }
    #[cfg(not(target_os = "android"))]
    { let _ = request; Ok(true) }
}
