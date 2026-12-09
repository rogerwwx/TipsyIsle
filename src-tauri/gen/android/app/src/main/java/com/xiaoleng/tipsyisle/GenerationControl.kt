package com.xiaoleng.tipsyisle

import android.app.Activity
import android.app.NotificationManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import app.tauri.annotation.*
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class GenerationArgs { lateinit var action: String; var key: String = ""; var value: Int = 0; var total: Int = 0 }

@TauriPlugin(permissions = [Permission(alias="progress", strings=["android.permission.POST_NOTIFICATIONS"])])
class GenerationControl(private val activity: Activity) : Plugin(activity) {
    private fun status(invoke: Invoke) {
        val manager = activity.getSystemService(NotificationManager::class.java)
        invoke.resolveObject(mapOf("unrestricted" to activity.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(activity.packageName), "notifications" to (manager.areNotificationsEnabled() && manager.getNotificationChannel(GenerationService.CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)))
    }
    @Command
    fun control(invoke: Invoke) = activity.runOnUiThread {
        try {
            val args = invoke.parseArgs(GenerationArgs::class.java)
            when(args.action) {
                "progress" -> { GenerationService.progress(args.key, args.value, args.total); invoke.resolve() }
                "story", "image", "media", "end" -> { require(args.key.matches(Regex("[a-zA-Z0-9-]{1,80}"))); GenerationService.change(activity.applicationContext,args.key,args.action.takeUnless { it == "end" }); invoke.resolve() }
                "status" -> status(invoke)
                "notifications" -> if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED && !asked()) {
                    activity.getPreferences(0).edit().putBoolean("generationNotificationsAsked",true).apply(); requestPermissionForAlias("progress",invoke,"notificationResult")
                } else { activity.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE,activity.packageName)); status(invoke) }
                "battery", "details" -> { val details=Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+activity.packageName)); val target=if(args.action=="battery") Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS) else details; try { activity.startActivity(target) } catch (_:android.content.ActivityNotFoundException) { activity.startActivity(details) }; status(invoke) }
                else -> invoke.reject("未知操作")
            }
        } catch (error: Exception) { invoke.reject(error.javaClass.simpleName) }
    }
    private fun asked()=activity.getPreferences(0).getBoolean("generationNotificationsAsked",false)
    @PermissionCallback fun notificationResult(invoke: Invoke)=status(invoke)
}
