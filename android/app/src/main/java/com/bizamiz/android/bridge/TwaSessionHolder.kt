package com.bizamiz.android.bridge

import android.content.Context
import androidx.browser.customtabs.CustomTabsCallback
import androidx.browser.customtabs.CustomTabsSession
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.ArrayDeque

/**
 * Keeps the active [CustomTabsSession] and its callback reachable while the browser is in the
 * foreground, and buffers navigation hints while the message channel opens. CRM call data
 * is live-only and requires a matching, explicitly bound tenant on the same channel.
 */
internal object TwaSessionHolder {
    private const val MAX_BUFFERED_EVENTS = 16

    private var contextRef: WeakReference<Context>? = null
    private var callbackRef: WeakReference<CustomTabsCallback>? = null
    private var sessionRef: WeakReference<CustomTabsSession>? = null

    @Volatile
    private var channelReady: Boolean = false

    private var callBusinessId: String? = null

    @Synchronized
    fun bindCallBusiness(businessId: String?) {
        callBusinessId = businessId?.trim()?.takeIf { channelReady && it.length in 1..64 }
    }

    @Synchronized
    fun clearCallBusiness(businessId: String? = null) {
        if (businessId == null || callBusinessId == businessId) callBusinessId = null
    }

    private val pendingEvents = ArrayDeque<Pair<String, JSONObject>>()
    private var pendingReconcileProvider: (() -> List<Pair<String, JSONObject>>)? = null

    @Synchronized
    fun hold(context: Context, callback: CustomTabsCallback, session: CustomTabsSession) {
        contextRef = WeakReference(context)
        callbackRef = WeakReference(callback)
        sessionRef = WeakReference(session)
        channelReady = false
        callBusinessId = null
    }

    @Synchronized
    fun setPendingReconcileProvider(provider: (() -> List<Pair<String, JSONObject>>)?) {
        pendingReconcileProvider = provider
    }

    @Synchronized
    fun isChannelReady(): Boolean = channelReady && sessionRef?.get() != null

    @Synchronized
    fun onChannelClosed(session: CustomTabsSession) {
        if (sessionRef?.get() === session) {
            channelReady = false
            callBusinessId = null
        }
    }

    @Synchronized
    fun onChannelReady(activeSession: CustomTabsSession) {
        if (sessionRef?.get() !== activeSession) return
        channelReady = true
        while (pendingEvents.isNotEmpty()) {
            val (name, payload) = pendingEvents.pollFirst() ?: break
            try {
                val frame = BridgeProtocol.encodeEvent(name, payload)
                activeSession.postMessage(frame, null)
            } catch (_: Exception) {
                // Drop malformed or unsendable frame rather than blocking subsequent events.
            }
        }
        val durableReconcileEvents = try {
            pendingReconcileProvider?.invoke().orEmpty()
        } catch (_: Exception) {
            emptyList()
        }
        for ((name, payload) in durableReconcileEvents) {
            try {
                val frame = BridgeProtocol.encodeEvent(name, payload)
                activeSession.postMessage(frame, null)
            } catch (_: Exception) {
                // Keep durable state in TenantSyncStateStore for next channel ready or status pull.
            }
        }
    }

    @Synchronized
    fun postEvent(name: String, payload: JSONObject): Boolean {
        if (name == BridgeProtocol.EVENT_CRM_CALL_ENDED &&
            (callBusinessId == null || callBusinessId != payload.optString("businessId", ""))
        ) return false
        val session = sessionRef?.get()
        if (channelReady && session != null) {
            return try {
                val frame = BridgeProtocol.encodeEvent(name, payload)
                session.postMessage(frame, null)
                true
            } catch (_: Exception) {
                enqueueForNextChannel(name, payload)
                false
            }
        }
        enqueueForNextChannel(name, payload)
        return false
    }

    @Synchronized
    fun enqueueForNextChannel(name: String, payload: JSONObject) {
        if (name == BridgeProtocol.EVENT_CRM_CALL_ENDED || !BridgeProtocol.ALLOWLISTED_EVENTS.contains(name)) return
        while (pendingEvents.size >= MAX_BUFFERED_EVENTS) {
            pendingEvents.pollFirst()
        }
        pendingEvents.addLast(name to payload)
    }

    @Synchronized
    fun clearPendingEvents() {
        pendingEvents.clear()
    }

    @Synchronized
    fun clear(callback: CustomTabsCallback) {
        if (callbackRef?.get() !== callback) return
        contextRef = null
        callbackRef = null
        sessionRef = null
        channelReady = false
        callBusinessId = null
        pendingReconcileProvider = null
    }
}
