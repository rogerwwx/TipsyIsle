package com.xiaoleng.tipsyisle

import android.app.Activity
import android.os.Build
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@TauriPlugin(permissions = [Permission(alias = "localNetwork", strings = ["android.permission.ACCESS_LOCAL_NETWORK"])])
class LocalNetworkPermission(private val activity: Activity) : Plugin(activity) {
    private fun granted() = Build.VERSION.SDK_INT < 37 || activity.applicationInfo.targetSdkVersion < 37 ||
        getPermissionState("localNetwork") == PermissionState.GRANTED

    @Command
    fun status(invoke: Invoke) = invoke.resolveObject(granted())

    @Command
    fun requestAccess(invoke: Invoke) {
        activity.runOnUiThread {
            if (granted()) invoke.resolveObject(true)
            else requestPermissionForAlias("localNetwork", invoke, "onPermissionResult")
        }
    }

    @PermissionCallback
    fun onPermissionResult(invoke: Invoke) = invoke.resolveObject(granted())
}
