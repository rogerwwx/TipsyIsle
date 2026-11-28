package com.xiaoleng.tipsyisle

import android.graphics.Bitmap
import android.net.http.SslError
import android.os.Message
import android.view.KeyEvent
import android.webkit.*

/** 保留 Wry 的资源和导航处理，单独接住渲染进程退出。 */
@Suppress("DEPRECATION")
internal class RecoveringWebViewClient(
    private val delegate: WebViewClient,
    private val recover: (WebView, RenderProcessGoneDetail) -> Unit,
) : WebViewClient() {
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        recover(view, detail)
        return true
    }
    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = delegate.shouldInterceptRequest(view, request)
    override fun shouldInterceptRequest(view: WebView, url: String) = delegate.shouldInterceptRequest(view, url)
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = delegate.shouldOverrideUrlLoading(view, request)
    override fun shouldOverrideUrlLoading(view: WebView, url: String) = delegate.shouldOverrideUrlLoading(view, url)
    override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) = delegate.onPageStarted(view, url, favicon)
    override fun onPageFinished(view: WebView, url: String) = delegate.onPageFinished(view, url)
    override fun onPageCommitVisible(view: WebView, url: String) = delegate.onPageCommitVisible(view, url)
    override fun onLoadResource(view: WebView, url: String) = delegate.onLoadResource(view, url)
    override fun doUpdateVisitedHistory(view: WebView, url: String, reload: Boolean) = delegate.doUpdateVisitedHistory(view, url, reload)
    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) = delegate.onReceivedError(view, request, error)
    override fun onReceivedError(view: WebView, code: Int, description: String, url: String) = delegate.onReceivedError(view, code, description, url)
    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) = delegate.onReceivedHttpError(view, request, response)
    override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) = delegate.onReceivedSslError(view, handler, error)
    override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, host: String, realm: String) = delegate.onReceivedHttpAuthRequest(view, handler, host, realm)
    override fun onReceivedClientCertRequest(view: WebView, request: ClientCertRequest) = delegate.onReceivedClientCertRequest(view, request)
    override fun onReceivedLoginRequest(view: WebView, realm: String, account: String?, args: String) = delegate.onReceivedLoginRequest(view, realm, account, args)
    override fun onFormResubmission(view: WebView, no: Message, yes: Message) = delegate.onFormResubmission(view, no, yes)
    override fun shouldOverrideKeyEvent(view: WebView, event: KeyEvent) = delegate.shouldOverrideKeyEvent(view, event)
    override fun onUnhandledKeyEvent(view: WebView, event: KeyEvent) = delegate.onUnhandledKeyEvent(view, event)
    override fun onScaleChanged(view: WebView, old: Float, new: Float) = delegate.onScaleChanged(view, old, new)
    override fun onSafeBrowsingHit(view: WebView, request: WebResourceRequest, threat: Int, response: SafeBrowsingResponse) = delegate.onSafeBrowsingHit(view, request, threat, response)
}
