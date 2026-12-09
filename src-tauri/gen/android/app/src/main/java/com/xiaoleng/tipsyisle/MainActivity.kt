package com.xiaoleng.tipsyisle

import android.os.Bundle
import android.util.AtomicFile
import android.util.Log
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.io.File
import org.json.JSONObject
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
    private var discoveryLock: android.net.wifi.WifiManager.MulticastLock? = null
    private var appWebView: WebView? = null
    private var fullscreenClient: FullscreenChromeClient? = null
    private var foreground = false
    private var deferredGenerationPause = false
    private val pauseGenerationPage: () -> Unit = {
        if (!foreground && deferredGenerationPause) {
            deferredGenerationPause = false
            appWebView?.onPause()
        }
    }
    fun deferGenerationPause(): Boolean = (!foreground && GenerationService.keepsStoryPageActive()).also { deferredGenerationPause = it }
    private var needsForegroundFrame = false
    private val restoreForegroundFrame = Runnable {
        val webView = appWebView
        if (webView != null && foreground && hasWindowFocus() && needsForegroundFrame) {
            needsForegroundFrame = false
            // The activity's focus and IME insets can arrive after WebView.onResume().
            ViewCompat.requestApplyInsets(webView)
            webView.requestLayout()
            webView.postInvalidateOnAnimation()
        }
    }
    private fun scheduleForegroundFrame() {
        appWebView?.let { webView ->
            webView.removeCallbacks(restoreForegroundFrame)
            webView.postOnAnimation(restoreForegroundFrame)
        }
    }
    override fun onResume() {
        deferredGenerationPause = false
        super.onResume()
        foreground = true
        GenerationService.activityVisible(this, true)
        if (needsForegroundFrame && hasWindowFocus()) scheduleForegroundFrame()
        val wifi = applicationContext.getSystemService(android.content.Context.WIFI_SERVICE) as android.net.wifi.WifiManager
        discoveryLock = wifi.createMulticastLock("tipsy-lan-discovery").apply { setReferenceCounted(false); acquire() }
    }
    override fun onPause() {
        foreground = false
        GenerationService.activityVisible(this, false)
        needsForegroundFrame = true
        appWebView?.removeCallbacks(restoreForegroundFrame)
        discoveryLock?.let { if (it.isHeld) it.release() }
        discoveryLock = null
        super.onPause()
    }
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && foreground && needsForegroundFrame) scheduleForegroundFrame()
    }
    override fun onDestroy() {
        if (GenerationService.onStoryIdle === pauseGenerationPage) GenerationService.onStoryIdle = null
        fullscreenClient?.onHideCustomView()
        fullscreenClient = null
        appWebView?.removeCallbacks(restoreForegroundFrame)
        appWebView = null
        super.onDestroy()
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        GenerationService.onStoryIdle = pauseGenerationPage
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
    }
    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        appWebView = webView
        // Wry installs its ChromeClient immediately after onWebViewCreate returns.
        webView.post {
            if (appWebView === webView) {
                webView.webViewClient.let { client -> webView.webViewClient = RecoveringWebViewClient(client, ::recoverRenderer) }
                webView.webChromeClient?.let { client ->
                    FullscreenChromeClient(this, client).also { fullscreenClient = it; webView.webChromeClient = it }
                }
            }
        }
        // Let WebView handle native text selection and the copy/paste action toolbar.
        webView.setOnLongClickListener(null)
        webView.isLongClickable = true
        // Resize the viewport around the IME and system bars instead of covering the composer.
        ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val params = view.layoutParams as? ViewGroup.MarginLayoutParams
            if (params != null) {
                val bottom = maxOf(bars.bottom, if (insets.isVisible(WindowInsetsCompat.Type.ime())) ime.bottom else 0)
                if (params.leftMargin != bars.left || params.topMargin != bars.top || params.rightMargin != bars.right || params.bottomMargin != bottom) {
                    params.setMargins(bars.left, bars.top, bars.right, bottom)
                    view.layoutParams = params
                }
            }
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(webView)
        if (foreground && needsForegroundFrame && hasWindowFocus()) scheduleForegroundFrame()
    }

    private fun recoverRenderer(webView: WebView, detail: RenderProcessGoneDetail) {
        // 页面已失效，记录不依赖 JavaScript，也不读取聊天或接口内容。
        val record = JSONObject().put("at", System.currentTimeMillis()).put("didCrash", detail.didCrash())
            .put("priority", detail.rendererPriorityAtExit())
        val file = AtomicFile(File(dataDir, "tipsy-renderer-exit.json"))
        try {
            val output = file.startWrite()
            try { output.write(record.toString().toByteArray(Charsets.UTF_8)); file.finishWrite(output) }
            catch (error: Exception) { file.failWrite(output); throw error }
        } catch (error: Exception) { Log.e("TipsyRenderer", "无法保存渲染进程退出记录", error) }
        Log.e("TipsyRenderer", "WebView 渲染进程已退出：$record")
        webView.removeCallbacks(restoreForegroundFrame)
        if (appWebView === webView) {
            fullscreenClient?.onHideCustomView()
            fullscreenClient = null
            appWebView = null
        }
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = android.view.Gravity.CENTER
            val padding = (24 * resources.displayMetrics.density).toInt()
            setPadding(padding, padding, padding, padding)
        }
        content.addView(TextView(this).apply {
            text = "页面进程意外停止\n\n可能与内存耗尽或 WebView 异常有关。请关闭后重新打开应用；退出记录已尝试保存在设备上，可在下次启动的诊断日志中查看。本次回复可能尚未保存。"
            textSize = 17f
        })
        content.addView(Button(this).apply {
            text = "关闭应用"
            setOnClickListener { finishAndRemoveTask() }
        })
        setContentView(content)
    }
}
