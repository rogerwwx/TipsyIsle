package com.xiaoleng.tipsyisle

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.*

class GenerationService : Service() {
    companion object {
        const val CHANNEL = "generation-progress"
        private const val ID = 4102
        private const val LIMIT = 30 * 60 * 1000L
        private data class Lease(val kind: String, val start: Long, var value: Int = 0, var total: Int = 0)
        private val leases = mutableMapOf<String, Lease>()
        private var instance: GenerationService? = null
        private var visible = false
        var onStoryIdle: (() -> Unit)? = null

        fun keepsStoryPageActive() = leases.values.any { it.kind == "story" && it.start + LIMIT > SystemClock.elapsedRealtime() }

        fun activityVisible(context: Context, active: Boolean) {
            visible = active
            if (active && leases.isEmpty()) context.getSystemService(NotificationManager::class.java).cancel(ID)
        }

        fun progress(key: String, value: Int, total: Int) {
            leases[key]?.let { it.value = maxOf(it.value, value); it.total = maxOf(it.total, total) }
        }

        fun change(context: Context, key: String, kind: String?) {
            val wasIdle = leases.isEmpty()
            if (kind == null) { if (leases.remove(key) == null) return }
            else leases.putIfAbsent(key, Lease(kind, SystemClock.elapsedRealtime()))
            val service = instance
            if (kind != null && wasIdle) {
                try { context.startForegroundService(Intent(context, GenerationService::class.java)) }
                catch (error: RuntimeException) { leases.remove(key); throw error }
            } else if (service != null) service.refresh()
            if (!keepsStoryPageActive()) onStoryIdle?.invoke()
        }
    }

    private val handler = Handler(Looper.getMainLooper())
    private var lock: PowerManager.WakeLock? = null
    private val tick = Runnable { refresh() }
    private var attached = false
    private var wakeUntil = 0L
    private var lastText: String? = null
    override fun onBind(intent: Intent?) = null
    override fun onCreate() {
        super.onCreate(); instance = this
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(CHANNEL, "生成进度", NotificationManager.IMPORTANCE_LOW))
    }
    private fun refresh(startId: Int? = null) {
        val now = SystemClock.elapsedRealtime()
        leases.entries.removeIf { it.value.start + LIMIT <= now }
        if (!keepsStoryPageActive()) onStoryIdle?.invoke()
        val stories = leases.values.filter { it.kind == "story" }
        val text = buildList {
            if (stories.isNotEmpty()) {
                val tokens = stories.sumOf { it.value.toLong() }
                val count = if (tokens < 1000) tokens.toString() else String.format(java.util.Locale.ROOT, "%.1fk", tokens / 1000.0)
                add("正在生成故事回复 · 已输出 ~$count tok · ${(now - stories.minOf { it.start }) / 1000}s")
            }
            for ((kind, images) in leases.values.filter { it.kind != "story" }.groupBy { it.kind }) {
                val total = images.sumOf { it.total }
                val label = if (kind == "image") "浮光显影中" else "正在生成插图"
                add(if (total > 0) "$label · 已处理 ${images.sumOf { it.value }}/$total 张" else label)
            }
        }.joinToString("\n").ifEmpty { "生成任务已结束" }
        val launch = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val complete = leases.isEmpty()
        val notification = Notification.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("微醺屿").setContentText(text.replace('\n', ' ')).setStyle(Notification.BigTextStyle().bigText(text))
            .setContentIntent(launch).setOnlyAlertOnce(true).setShowWhen(false).setOngoing(!complete).setAutoCancel(complete)
            .setTimeoutAfter(if (complete) 60_000L else 0L).apply {
                if (!complete && Build.VERSION.SDK_INT >= 31) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            }.build()
        val manager = getSystemService(NotificationManager::class.java)
        if (!attached) {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC) else startForeground(ID, notification)
            attached = true
        } else if (text != lastText && !complete) manager.notify(ID, notification)
        lastText = text
        handler.removeCallbacks(tick)
        if (complete) {
            stopForeground(if (visible) STOP_FOREGROUND_REMOVE else STOP_FOREGROUND_DETACH)
            attached = false
            if (!visible) manager.notify(ID, notification)
            release(); if (startId == null) stopSelf() else stopSelf(startId); return
        }
        val until = leases.values.maxOf { it.start } + LIMIT
        if (until != wakeUntil || lock?.isHeld != true) {
            val wake = lock ?: getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TipsyIsle:generation").apply { setReferenceCounted(false); lock = this }
            wake.acquire((until - now).coerceAtLeast(1)); wakeUntil = until
        }
        handler.postDelayed(tick, 1800L)
    }
    private fun release() { handler.removeCallbacks(tick); lock?.let { if (it.isHeld) it.release() }; lock = null; if (attached) stopForeground(STOP_FOREGROUND_REMOVE); attached = false }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int { refresh(startId); return START_NOT_STICKY }
    override fun onTimeout(startId: Int, fgsType: Int) { leases.clear(); onStoryIdle?.invoke(); release(); stopSelf() }
    override fun onDestroy() { instance = null; release(); super.onDestroy() }
}
