package com.bizamiz.android.bridge

import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.browser.customtabs.CustomTabsCallback
import androidx.browser.customtabs.CustomTabsService
import androidx.browser.customtabs.CustomTabsSession
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Carries the bridge over the Custom Tabs post-message channel that Chrome opens inside the TWA.
 *
 * Flow: after the TWA finishes navigating, ask for a channel to the web origin. Chrome then
 * delivers a MessagePort to the page. When the channel is ready, announce `bridge.ready`. Answer
 * each page request through [BridgeCommandRouter], which accepts only named commands.
 *
 * [origin] is both the source and the target. The Digital Asset Links statement for this origin
 * is what makes the app's `use_as_origin` valid (see public/.well-known/assetlinks.json).
 */
class TwaChannelCallback(
    private val router: BridgeCommandRouter,
    private val origin: Uri,
) : CustomTabsCallback() {

    private val main = Handler(Looper.getMainLooper())
    // AndroidX delivers callbacks on the main thread. Native handlers may wait for an
    // activity result that also needs that thread. Serialize the handlers off-main.
    private val worker = ThreadPoolExecutor(
        1, 1, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue(8),
    ) { runnable -> Thread(runnable, "bizamiz-twa-bridge").apply { isDaemon = true } }
    private var session: CustomTabsSession? = null
    private var validated = false
    private var navigationFinished = false
    private var channelRequested = false
    private var channelReady = false
    @Volatile private var channelGeneration = 0

    fun attach(session: CustomTabsSession) {
        this.session = session
        session.validateRelationship(CustomTabsService.RELATION_USE_AS_ORIGIN, origin, null)
    }

    fun detach() {
        invalidateChannel()
        session = null
        worker.shutdownNow()
    }

    private fun invalidateChannel() {
        session?.let(TwaSessionHolder::onChannelClosed)
        channelRequested = false
        channelReady = false
        channelGeneration++
        worker.queue.clear()
    }

    override fun onRelationshipValidationResult(relation: Int, requestedOrigin: Uri, result: Boolean, extras: Bundle?) {
        if (relation != CustomTabsService.RELATION_USE_AS_ORIGIN || requestedOrigin != origin) return
        validated = result
        if (validated) requestChannelIfReady() else invalidateChannel()
    }

    override fun onNavigationEvent(navigationEvent: Int, extras: Bundle?) {
        when (navigationEvent) {
            NAVIGATION_STARTED, NAVIGATION_FAILED, NAVIGATION_ABORTED -> {
                navigationFinished = false
                invalidateChannel()
            }
            NAVIGATION_FINISHED -> {
                navigationFinished = true
                requestChannelIfReady()
            }
        }
    }

    private fun requestChannelIfReady() {
        if (!validated || !navigationFinished || channelRequested) return
        // Chrome grants the channel only to the same explicit target origin.
        channelRequested = session?.requestPostMessageChannel(origin, origin, Bundle()) == true
    }

    override fun onMessageChannelReady(extras: Bundle?) {
        val active = session ?: return
        if (!channelRequested || channelReady) return
        channelReady = post(active, router.readyEvent())
        if (channelReady) TwaSessionHolder.onChannelReady(active)
    }

    override fun onPostMessage(message: String, extras: Bundle?) {
        val active = session ?: return
        if (!channelReady) return
        val generation = channelGeneration
        val queuedAt = SystemClock.elapsedRealtime()
        try {
            worker.execute {
                if (channelGeneration != generation) return@execute
                val reply = if (SystemClock.elapsedRealtime() - queuedAt > MAX_QUEUE_WAIT_MS) {
                    busyReply(message)
                } else {
                    router.handleFrame(message)
                } ?: return@execute
                main.post {
                    if (session === active && channelGeneration == generation) {
                        post(active, reply)
                    }
                }
            }
        } catch (_: RejectedExecutionException) {
            busyReply(message)?.let { post(active, it) }
        }
    }

    private fun post(session: CustomTabsSession, frame: String): Boolean = try {
        session.postMessage(frame, null) == CustomTabsService.RESULT_SUCCESS
    } catch (_: RuntimeException) {
        // The browser connection can go away while a native prompt is still open.
        false
    }

    private fun busyReply(message: String): String? {
        val id = BridgeProtocol.parseRequestEnvelope(message)?.id ?: return null
        return BridgeProtocol.encodeErrorResponse(id, BridgeProtocol.ERR_TIMEOUT, "Native bridge is busy.")
    }

    private companion object {
        const val MAX_QUEUE_WAIT_MS = 4_000L
    }
}
