package com.bizamiz.android

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.ClipData
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.annotation.RequiresApi
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsServiceConnection
import androidx.browser.trusted.TrustedWebActivityIntentBuilder
import androidx.core.content.FileProvider
import com.bizamiz.android.biometric.AndroidBiometricGateway
import com.bizamiz.android.bridge.BridgeCommandRouter
import com.bizamiz.android.bridge.BridgeCommandRouter.CommandOutcome
import com.bizamiz.android.bridge.BridgeProtocol
import com.bizamiz.android.bridge.InstallationId
import com.bizamiz.android.bridge.TwaChannelCallback
import com.bizamiz.android.bridge.TwaSessionHolder
import com.bizamiz.android.callerid.BizaCallScreeningService
import com.bizamiz.android.callerid.CallLifecycleTracker
import com.bizamiz.android.callerid.CallerIdCache
import com.bizamiz.android.media.AndroidMediaPickerAndShare
import com.bizamiz.android.navigation.AppLinkRouter
import com.bizamiz.android.navigation.LaunchDecision
import com.bizamiz.android.notifications.NotificationChannelManager
import com.bizamiz.android.printing.AndroidPrintingGateway
import com.bizamiz.android.scanner.AndroidBarcodeScanner
import com.bizamiz.android.sync.TenantSyncStateStore
import com.bizamiz.android.updates.AppUpdateChecker
import com.bizamiz.android.updates.AppUpdateScheduler
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.mlkit.common.MlKitException
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Opens the configured Bizamiz web origin inside a Trusted Web Activity and binds
 * the versioned native bridge (v3) over the Custom Tabs postMessage channel.
 *
 * Uses a platform Activity; devices without Google Play services can still use the web scanner.
 */
class TwaLauncherActivity : Activity() {

    private var connection: CustomTabsServiceConnection? = null
    private var channelCallback: TwaChannelCallback? = null
    private var launched = false

    private val pendingNotificationPermissionResult = AtomicReference<CountDownLatch?>(null)
    private val pendingBluetoothPermissionResult = AtomicReference<CountDownLatch?>(null)
    private class CredentialConfirmation {
        val done = CountDownLatch(1)
        var confirmed = false
    }

    private class MediaSelection {
        val done = CountDownLatch(1)
        @Volatile var abandoned = false
        var result: Pair<Int, Intent?>? = null
    }

    private val pendingCredentialConfirmation = AtomicReference<CredentialConfirmation?>(null)
    private val pendingMediaSelection = AtomicReference<MediaSelection?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        NotificationChannelManager.ensureChannelsCreated(this)
        // Stable Android builds are published on GitHub Releases; the launch check
        // and the daily worker only ever post a notification (production flavor only).
        AppUpdateScheduler.schedule(this)
        AppUpdateChecker.checkInBackground(this)
        AndroidMediaPickerAndShare.cleanupTempFiles(cacheDir)
        AndroidMediaPickerAndShare.cleanupTempFiles(File(cacheDir, "camera-captures"))
        enqueueNotificationDeepLinkIfPresent(intent)
        launch(intent?.data)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        enqueueNotificationDeepLinkIfPresent(intent)
        launched = false
        launch(intent.data)
    }

    override fun onResume() {
        super.onResume()
        if (CallLifecycleTracker.shared.getActiveSession() != null) {
            BizaCallScreeningService.emitCompletedCallIfAny()
        }
    }

    private fun enqueueNotificationDeepLinkIfPresent(incomingIntent: Intent?) {
        if (incomingIntent == null) return
        val dataUri = incomingIntent.data
        val rawPath = incomingIntent.getStringExtra(NotificationChannelManager.EXTRA_NOTIFICATION_PATH)
            ?: if (dataUri?.scheme == "bizamiz" && dataUri.host == "app") {
                val p = dataUri.encodedPath ?: "/dashboard"
                val q = dataUri.encodedQuery
                    ?.split("&")
                    ?.filterNot { it.startsWith("businessId=") || it.startsWith("category=") }
                    ?.joinToString("&")
                    ?.takeIf { it.isNotEmpty() }
                if (q != null) "$p?$q" else p
            } else {
                null
            }
        val cleanPath = rawPath?.trim()?.takeIf { it.startsWith("/") && !it.startsWith("//") } ?: return
        val businessId = incomingIntent.getStringExtra(NotificationChannelManager.EXTRA_NOTIFICATION_BUSINESS_ID)
            ?: dataUri?.getQueryParameter("businessId")
        val category = incomingIntent.getStringExtra(NotificationChannelManager.EXTRA_NOTIFICATION_CATEGORY)
            ?: dataUri?.getQueryParameter("category")

        val payload = BridgeProtocol.buildNavigationDeepLinkEventPayload(
            path = cleanPath,
            businessId = businessId,
            notificationCategory = category,
        )
        // A tap launches a new TWA session. Only its authenticated registrar may
        // resolve the tenant and route; do not deliver this to the previous tab.
        TwaSessionHolder.enqueueForNextChannel(BridgeProtocol.EVENT_NAVIGATION_DEEP_LINK, payload)
    }

    override fun onRestart() {
        super.onRestart()
        // When the user backs out of the Custom Tab / TWA, finish the launcher activity
        // instead of immediately re-launching the tab in a loop.
        if (launched) {
            finish()
        }
    }

    override fun onDestroy() {
        disconnectBrowser()
        super.onDestroy()
    }

    private fun disconnectBrowser() {
        channelCallback?.let {
            it.detach()
            TwaSessionHolder.clear(it)
        }
        channelCallback = null
        connection?.let {
            try {
                unbindService(it)
            } catch (_: IllegalArgumentException) {
                // Service was already unbound by the system.
            }
        }
        connection = null
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        when (requestCode) {
            REQ_POST_NOTIFICATIONS -> pendingNotificationPermissionResult.getAndSet(null)?.countDown()
            REQ_BLUETOOTH_PERMISSIONS -> pendingBluetoothPermissionResult.getAndSet(null)?.countDown()
        }
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        when (requestCode) {
            REQ_CONFIRM_DEVICE_CREDENTIAL -> pendingCredentialConfirmation.getAndSet(null)?.let {
                it.confirmed = resultCode == RESULT_OK
                it.done.countDown()
            }
            REQ_PICK_MEDIA -> pendingMediaSelection.getAndSet(null)?.let {
                it.result = resultCode to data
                it.done.countDown()
            }
        }
    }

    private fun launch(data: Uri?) {
        // Notification schemes open the app home; their path lives only in the bridge event.
        when (val decision = AppLinkRouter.decide(data?.toString(), BuildConfig.WEB_ORIGIN)) {
            LaunchDecision.NotConfigured -> showFallback(OfflineActivity.REASON_NOT_CONFIGURED, null)
            is LaunchDecision.Open -> openInTwa(decision.url)
        }
    }

    private fun openInTwa(url: String) {
        disconnectBrowser()
        if (!isNetworkReachable()) {
            showFallback(OfflineActivity.REASON_OFFLINE, url)
            return
        }
        val provider = CustomTabsClient.getPackageName(this, null)
        if (provider == null) {
            showFallback(OfflineActivity.REASON_BROWSER_UNAVAILABLE, url)
            return
        }

        val origin = Uri.parse(BuildConfig.WEB_ORIGIN)
        val callback = TwaChannelCallback(router = buildRouter(BuildConfig.WEB_ORIGIN), origin = origin)
        channelCallback = callback

        val serviceConnection = object : CustomTabsServiceConnection() {
            override fun onCustomTabsServiceConnected(name: ComponentName, client: CustomTabsClient) {
                if (channelCallback !== callback || launched || isFinishing || isDestroyed) return
                launched = true

                client.warmup(0L)
                val session = client.newSession(callback)
                if (session == null) {
                    showFallback(OfflineActivity.REASON_BROWSER_UNAVAILABLE, url)
                    return
                }
                TwaSessionHolder.hold(this@TwaLauncherActivity, callback, session)
                callback.attach(session)

                val twaIntent = TrustedWebActivityIntentBuilder(Uri.parse(url)).build(session)
                twaIntent.launchTrustedWebActivity(this@TwaLauncherActivity)
            }

            override fun onServiceDisconnected(name: ComponentName) {
                if (channelCallback === callback) disconnectBrowser()
            }
        }
        connection = serviceConnection
        val bound = CustomTabsClient.bindCustomTabsService(this, provider, serviceConnection)
        if (!bound) {
            connection = null
            showFallback(OfflineActivity.REASON_BROWSER_UNAVAILABLE, url)
        }
    }

    private fun buildRouter(trustedOrigin: String): BridgeCommandRouter {
        val callerIdCache = CallerIdCache.fromContext(applicationContext)
        val syncStore = TenantSyncStateStore.fromContext(
            context = applicationContext,
            onClearTenant = { businessId ->
                TwaSessionHolder.clearCallBusiness(businessId)
                CallLifecycleTracker.shared.clearTenant(businessId)
                callerIdCache.clearTenant(businessId)
            },
            onClearAll = {
                TwaSessionHolder.clearCallBusiness()
                callerIdCache.clearAll()
                NotificationChannelManager.clearPushToken(applicationContext)
                TwaSessionHolder.clearPendingEvents()
                CallLifecycleTracker.shared.clear()
            },
        )
        TwaSessionHolder.setPendingReconcileProvider {
            syncStore.drainDurablePendingReconcileEvents()
        }

        return BridgeCommandRouter(
            trustedOrigin = trustedOrigin,
            environment = BuildConfig.APP_ENVIRONMENT,
            appVersionName = BuildConfig.VERSION_NAME,
            appVersionCode = BuildConfig.VERSION_CODE,
            enabledCapabilities = buildList {
                add(BridgeProtocol.CAP_NOTIFICATIONS)
                if (GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(applicationContext) == ConnectionResult.SUCCESS) {
                    add(BridgeProtocol.CAP_BARCODE_SCAN)
                }
                add(BridgeProtocol.CAP_PRINTER)
                add(BridgeProtocol.CAP_CRM_CALLER_ID)
                add(BridgeProtocol.CAP_BIOMETRIC)
                add(BridgeProtocol.CAP_SHARE)
                add(BridgeProtocol.CAP_MEDIA_CAPTURE)
                add(BridgeProtocol.CAP_BACKGROUND_SYNC)
            },
            notificationPermissionProvider = ::readNotificationPermissionState,
            installationIdProvider = { InstallationId.read(applicationContext) },
            notificationsRegisterHandler = ::handleNotificationsRegister,
            biometricStatusHandler = {
                CommandOutcome.Success(AndroidBiometricGateway.readStatus(applicationContext))
            },
            biometricAuthenticateHandler = ::handleBiometricAuthenticate,
            scannerScanHandler = { handleScannerScan() },
            mediaPickHandler = ::handleMediaPick,
            shareOpenHandler = { payload ->
                val title = payload.optString("title", "اشتراک‌گذاری")
                val text = payload.optString("text", "").takeIf { it.isNotBlank() }
                val url = payload.optString("url", "").takeIf { it.isNotBlank() }
                val chooser = AndroidMediaPickerAndShare.createShareChooserIntent(title, text, url)
                runOnUiThread { startActivity(chooser) }
                CommandOutcome.Success(
                    JSONObject()
                        .put("shared", true)
                        .put("target", "android_sharesheet"),
                )
            },
            printerDiscoverHandler = { payload ->
                handlePrinterDiscover(payload)
            },
            printerPrintHandler = { payload ->
                handlePrinterPrint(payload)
            },
            callerIdStatusHandler = { payload ->
                val businessId = payload.optString("businessId", "").takeIf { it.isNotBlank() }
                if (payload.optBoolean("bindCallEvents", false)) {
                    TwaSessionHolder.bindCallBusiness(businessId)
                }
                CommandOutcome.Success(
                    callerIdCache.status(
                        businessId = businessId,
                        roleHeld = CallerIdCache.isCallScreeningRoleHeld(applicationContext),
                        supported = CallerIdCache.isCallScreeningSupported(),
                    ),
                )
            },
            callerIdSyncHandler = { payload ->
                handleCallerIdSync(callerIdCache, payload)
            },
            syncStatusHandler = { payload ->
                val businessId = payload.optString("businessId", "").takeIf { it.isNotBlank() }
                CommandOutcome.Success(
                    syncStore.readStatus(
                        businessId = businessId,
                        networkAvailable = isNetworkReachable(),
                    ),
                )
            },
            syncTriggerHandler = syncTrigger@{ payload ->
                val action = payload.optString("action", "enqueue")
                val businessId = payload.optString("businessId", "").takeIf { it.isNotBlank() }
                val pendingCount = payload.optInt("pendingCount", 0)
                val installationId = InstallationId.read(applicationContext)
                val claimedInstallationId = payload.optString("installationId", "").takeIf { it.isNotBlank() }
                if (claimedInstallationId != null && claimedInstallationId != installationId) {
                    return@syncTrigger CommandOutcome.Failure(BridgeProtocol.ERR_INVALID_PAYLOAD, "Installation does not match this app.")
                }
                val sessionGeneration = if (payload.isNull("sessionGeneration")) {
                    null
                } else {
                    payload.optInt("sessionGeneration", -1).takeIf { it >= 0 }
                }
                val syncRequestId = payload.optString("syncRequestId", "").takeIf { it.isNotBlank() }
                CommandOutcome.Success(
                    syncStore.recordSyncRequest(
                        businessId = businessId,
                        action = action,
                        pendingCount = pendingCount,
                        installationId = installationId,
                        sessionGeneration = sessionGeneration,
                        syncRequestId = syncRequestId,
                    ),
                )
            },
            syncAcknowledgeHandler = { payload ->
                val businessId = payload.optString("businessId", "").takeIf { it.isNotBlank() }
                val syncRequestId = payload.optString("syncRequestId", "").takeIf { it.isNotBlank() }
                val flushedCount = payload.optInt("flushedCount", 0)
                val remainingCount = payload.optInt("remainingCount", 0)
                val failedCount = payload.optInt("failedCount", 0)
                val conflictCount = payload.optInt("conflictCount", 0)
                val transientFailure = payload.optBoolean("transientFailure", false)
                val revoked = payload.optBoolean("revoked", false)
                val installationId = payload.optString("installationId", "").takeIf { it.isNotBlank() }
                val sessionGeneration = if (payload.isNull("sessionGeneration")) {
                    null
                } else {
                    payload.optInt("sessionGeneration", -1).takeIf { it >= 0 }
                }
                val completedAt = payload.optString("completedAt", "").takeIf { it.isNotBlank() }
                val ackResult = if (completedAt != null) {
                    syncStore.acknowledgeSyncCompletion(
                        businessId = businessId,
                        syncRequestId = syncRequestId,
                        flushedCount = flushedCount,
                        remainingCount = remainingCount,
                        installationId = installationId,
                        sessionGeneration = sessionGeneration,
                        failedCount = failedCount,
                        conflictCount = conflictCount,
                        transientFailure = transientFailure,
                        revoked = revoked,
                        completedAtIso = completedAt,
                    )
                } else {
                    syncStore.acknowledgeSyncCompletion(
                        businessId = businessId,
                        syncRequestId = syncRequestId,
                        flushedCount = flushedCount,
                        remainingCount = remainingCount,
                        installationId = installationId,
                        sessionGeneration = sessionGeneration,
                        failedCount = failedCount,
                        conflictCount = conflictCount,
                        transientFailure = transientFailure,
                        revoked = revoked,
                    )
                }

                if (ackResult.optBoolean("accepted", false) && !transientFailure && ackResult.optInt("flushedCount", 0) > 0) {
                    val syncedAt = ackResult.optString("lastSyncedAt", "").takeIf { it.isNotBlank() }
                    if (syncedAt != null) {
                        TwaSessionHolder.postEvent(
                            BridgeProtocol.EVENT_SYNC_COMPLETED,
                            BridgeProtocol.buildSyncCompletedEventPayload(
                                businessId = businessId,
                                syncedAt = syncedAt,
                                revoked = false,
                                flushedCount = ackResult.optInt("flushedCount", 0),
                                remainingCount = ackResult.optInt("remainingCount", 0),
                                syncRequestId = syncRequestId,
                            ),
                        )
                    }
                }
                CommandOutcome.Success(ackResult)
            },
        )
    }

    private fun readNotificationPermissionState(): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val perm = checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
            if (perm != PackageManager.PERMISSION_GRANTED) {
                return BridgeProtocol.PERMISSION_DENIED
            }
        }
        val manager = getSystemService(NotificationManager::class.java)
        return if (manager?.areNotificationsEnabled() != false) {
            BridgeProtocol.PERMISSION_GRANTED
        } else {
            BridgeProtocol.PERMISSION_DENIED
        }
    }

    private fun handleNotificationsRegister(payload: JSONObject): CommandOutcome {
        val promptIfNeeded = payload.optBoolean("promptIfNeeded", true)
        if (promptIfNeeded &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            val latch = CountDownLatch(1)
            pendingNotificationPermissionResult.set(latch)
            runOnUiThread {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_POST_NOTIFICATIONS)
            }
            latch.await(15, TimeUnit.SECONDS)
        }

        val permissionState = readNotificationPermissionState()
        val requestedChannels = mutableListOf<String>()
        val channelsArr = payload.optJSONArray("channels")
        if (channelsArr != null) {
            for (i in 0 until channelsArr.length()) {
                val id = channelsArr.optString(i, "")
                if (BridgeProtocol.NOTIFICATION_CHANNELS.contains(id)) {
                    requestedChannels.add(id)
                }
            }
        }
        val effectiveChannels = NotificationChannelManager.setEnabledChannels(
            applicationContext,
            requestedChannels,
        )

        val token = if (permissionState == BridgeProtocol.PERMISSION_GRANTED) {
            NotificationChannelManager.resolvePushToken(applicationContext)
        } else {
            null
        }
        return CommandOutcome.Success(
            JSONObject()
                .put("permission", permissionState)
                .put("fcmToken", token ?: JSONObject.NULL)
                .put("pushProvider", if (token != null) "fcm" else "none")
                .put("channels", JSONArray(effectiveChannels)),
        )
    }

    @Suppress("DEPRECATION")
    private fun handleBiometricAuthenticate(payload: JSONObject): CommandOutcome {
        val status = AndroidBiometricGateway.readStatus(applicationContext)
        if (!status.optBoolean("available", false)) {
            return CommandOutcome.Failure(
                BridgeProtocol.ERR_UNSUPPORTED_CAPABILITY,
                "Biometric or device credential lock is not available on this device.",
            )
        }
        val challengeId = payload.optString("challengeId", "").takeIf { it.isNotBlank() }
        val promptTitle = payload.optString(
            "title",
            payload.optString("promptTitle", "تأیید هویت بیومتریک"),
        )
        val promptSubtitle = payload.optString(
            "subtitle",
            payload.optString("promptSubtitle", "برای ادامه هویت خود را تأیید کنید"),
        )

        val allowDeviceCredential = payload.optBoolean("allowDeviceCredential", true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return confirmWithBiometricPrompt(promptTitle, promptSubtitle, challengeId, allowDeviceCredential)
        }
        val keyguard = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
            ?: return CommandOutcome.Failure(BridgeProtocol.ERR_UNSUPPORTED_CAPABILITY)

        if (!allowDeviceCredential) {
            return CommandOutcome.Failure(BridgeProtocol.ERR_UNSUPPORTED_CAPABILITY, "Biometric-only confirmation is unavailable.")
        }
        val confirmIntent = keyguard.createConfirmDeviceCredentialIntent(promptTitle, promptSubtitle)
            ?: return CommandOutcome.Failure(BridgeProtocol.ERR_UNSUPPORTED_CAPABILITY, "Device credential confirmation is unavailable.")

        val confirmation = CredentialConfirmation()
        if (!pendingCredentialConfirmation.compareAndSet(null, confirmation)) {
            return CommandOutcome.Failure(BridgeProtocol.ERR_NATIVE_FAILURE, "Device credential confirmation is already open.")
        }
        runOnUiThread {
            try {
                if (isFinishing || isDestroyed) error("Activity is not available")
                startActivityForResult(confirmIntent, REQ_CONFIRM_DEVICE_CREDENTIAL)
            } catch (_: Exception) {
                pendingCredentialConfirmation.compareAndSet(confirmation, null)
                confirmation.done.countDown()
            }
        }
        if (!confirmation.done.await(45, TimeUnit.SECONDS)) {
            return CommandOutcome.Failure(BridgeProtocol.ERR_TIMEOUT, "Device credential confirmation timed out.")
        }
        return if (confirmation.confirmed) {
            CommandOutcome.Success(
                AndroidBiometricGateway.buildSuccessResult(
                    method = "device_credential",
                    challengeId = challengeId,
                    verifiedAtIso = utcNowIso(),
                ),
            )
        } else {
            CommandOutcome.Failure(BridgeProtocol.ERR_USER_CANCELLED, "Biometric authentication cancelled.")
        }
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun confirmWithBiometricPrompt(
        title: String,
        subtitle: String,
        challengeId: String?,
        allowDeviceCredential: Boolean,
    ): CommandOutcome {
        val authenticators = BiometricManager.Authenticators.BIOMETRIC_STRONG or
            (if (allowDeviceCredential) BiometricManager.Authenticators.DEVICE_CREDENTIAL else 0)
        val manager = getSystemService(BiometricManager::class.java)
        if (manager?.canAuthenticate(authenticators) != BiometricManager.BIOMETRIC_SUCCESS) {
            return CommandOutcome.Failure(BridgeProtocol.ERR_UNSUPPORTED_CAPABILITY, "No permitted authenticator is available.")
        }
        val latch = CountDownLatch(1)
        val outcome = AtomicReference<CommandOutcome>()
        val cancellation = CancellationSignal()
        fun complete(result: CommandOutcome) {
            if (outcome.compareAndSet(null, result)) latch.countDown()
        }
        val cancelled = CommandOutcome.Failure(BridgeProtocol.ERR_USER_CANCELLED, "Biometric authentication cancelled.")
        val failed = CommandOutcome.Failure(BridgeProtocol.ERR_NATIVE_FAILURE, "Biometric authentication failed.")
        runOnUiThread {
            if (isFinishing || isDestroyed || cancellation.isCanceled) {
                complete(cancelled)
                return@runOnUiThread
            }
            try {
                val builder = BiometricPrompt.Builder(this)
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setAllowedAuthenticators(authenticators)
                if (!allowDeviceCredential) builder.setNegativeButton("لغو", mainExecutor) { _, _ -> complete(cancelled) }
                builder.build().authenticate(cancellation, mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        val method = when (result.authenticationType) {
                            BiometricPrompt.AUTHENTICATION_RESULT_TYPE_BIOMETRIC -> "biometric"
                            BiometricPrompt.AUTHENTICATION_RESULT_TYPE_DEVICE_CREDENTIAL ->
                                if (allowDeviceCredential) "device_credential" else null
                            else -> null
                        }
                        complete(if (method == null) failed else CommandOutcome.Success(
                            AndroidBiometricGateway.buildSuccessResult(method, challengeId, utcNowIso()),
                        ))
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        complete(when (errorCode) {
                            BiometricPrompt.BIOMETRIC_ERROR_CANCELED, BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED -> cancelled
                            else -> failed
                        })
                    }
                })
            } catch (_: Exception) {
                complete(failed)
            }
        }
        return try {
            if (latch.await(45, TimeUnit.SECONDS)) outcome.get()
            else CommandOutcome.Failure(BridgeProtocol.ERR_TIMEOUT, "Biometric authentication timed out.")
        } finally {
            if (outcome.get() == null) cancellation.cancel()
        }
    }

    private fun handleScannerScan(): CommandOutcome {
        val unavailable = CommandOutcome.Failure(
            BridgeProtocol.ERR_UNSUPPORTED_CAPABILITY,
            "Google Code Scanner is unavailable; use the web camera scanner.",
        )
        val latch = CountDownLatch(1)
        val outcome = AtomicReference<CommandOutcome>()
        val cancelled = CommandOutcome.Failure(BridgeProtocol.ERR_USER_CANCELLED, "Scan cancelled.")
        val timedOut = CommandOutcome.Failure(BridgeProtocol.ERR_TIMEOUT, "Barcode scan timed out.")
        fun complete(result: CommandOutcome) {
            if (outcome.compareAndSet(null, result)) latch.countDown()
        }
        runOnUiThread {
            if (outcome.get() != null) return@runOnUiThread
            if (isFinishing || isDestroyed) {
                complete(unavailable)
                return@runOnUiThread
            }
            try {
                GmsBarcodeScanning.getClient(this).startScan()
                    .addOnSuccessListener { barcode ->
                        val scan = AndroidBarcodeScanner.buildScanResult(
                            rawValue = barcode.rawValue.orEmpty(),
                            rawFormat = barcode.format.toString(),
                        )
                        complete(
                            if (scan != null) CommandOutcome.Success(scan)
                            else CommandOutcome.Failure(BridgeProtocol.ERR_INVALID_PAYLOAD, "Empty barcode value."),
                        )
                    }
                    .addOnCanceledListener { complete(cancelled) }
                    .addOnFailureListener { error ->
                        complete(if ((error as? MlKitException)?.errorCode == MlKitException.CODE_SCANNER_CANCELLED) {
                            cancelled
                        } else {
                            unavailable
                        })
                    }
            } catch (_: Exception) {
                complete(unavailable)
            }
        }
        return try {
            if (!latch.await(30, TimeUnit.SECONDS)) complete(timedOut)
            outcome.get()
        } finally {
            // startScan has no caller cancellation handle. Prevent a queued launch
            // and ignore late results when the bridge worker is torn down.
            complete(cancelled)
        }
    }

    @Suppress("DEPRECATION")
    private fun handleMediaPick(payload: JSONObject): CommandOutcome {
        val source = payload.optString("mode", payload.optString("source", "document"))
        val multiple = payload.optBoolean("multiple", false)
        val acceptArr = payload.optJSONArray("acceptMimeTypes") ?: payload.optJSONArray("accept")
        val acceptTypes = mutableListOf<String>()
        if (acceptArr != null) {
            for (i in 0 until acceptArr.length()) {
                val mime = acceptArr.optString(i, "")
                if (mime.isNotBlank()) acceptTypes.add(mime)
            }
        }
        val captureFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        var captureFile: File? = null
        var captureUri: Uri? = null
        val selection = MediaSelection()
        val unavailable = CommandOutcome.Failure(BridgeProtocol.ERR_NATIVE_FAILURE, "Media picker is unavailable.")
        return try {
            val intent = if (source == "camera") {
                val directory = File(cacheDir, "camera-captures").apply { mkdirs() }
                val file = File.createTempFile("biza_temp_capture_", ".jpg", directory)
                captureFile = file
                val output = FileProvider.getUriForFile(this, "$packageName.camera-files", file)
                captureUri = output
                Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                    putExtra(MediaStore.EXTRA_OUTPUT, output)
                    clipData = ClipData.newRawUri("capture", output)
                    addFlags(captureFlags)
                }
            } else {
                Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (acceptTypes.size == 1) acceptTypes[0] else "*/*"
                    if (acceptTypes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
                }
            }
            if (!pendingMediaSelection.compareAndSet(null, selection)) return unavailable
            runOnUiThread {
                if (pendingMediaSelection.get() !== selection) return@runOnUiThread
                if (selection.abandoned) {
                    pendingMediaSelection.compareAndSet(selection, null)
                    return@runOnUiThread
                }
                try {
                    if (isFinishing || isDestroyed) error("Activity is not available")
                    startActivityForResult(intent, REQ_PICK_MEDIA)
                } catch (_: Exception) {
                    pendingMediaSelection.compareAndSet(selection, null)
                    selection.done.countDown()
                }
            }
            // Keep the slot occupied until the result comes in so a late callback cannot
            // be mistaken for a second selection with the same request code.
            if (!selection.done.await(60, TimeUnit.SECONDS)) {
                return CommandOutcome.Failure(BridgeProtocol.ERR_TIMEOUT, "Media picker timed out.")
            }
            val (resultCode, resultIntent) = selection.result ?: return unavailable
            if (resultCode != RESULT_OK) {
                return CommandOutcome.Failure(BridgeProtocol.ERR_USER_CANCELLED, "Media selection cancelled.")
            }
            val outputUri = captureUri
            val badSelection = CommandOutcome.Failure(
                BridgeProtocol.ERR_INVALID_PAYLOAD, "The selected files cannot be transferred through the native bridge.",
            )
            val uris = if (outputUri != null) listOf(outputUri) else buildSet {
                resultIntent?.data?.let { add(it) }
                if (multiple) resultIntent?.clipData?.let { clip ->
                    if (clip.itemCount > 10) return badSelection
                    for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { add(it) }
                }
            }.toList()
            if (uris.isEmpty() || uris.size > 10) return badSelection
            // The entire response is a UTF-16 string on a shared Binder transaction buffer.
            // Leave room for base64 expansion, JSON, and concurrent transactions.
            var remainingBytes = 192 * 1024
            val files = uris.map { uri ->
                if (uri.scheme != "content" || (outputUri == null && !DocumentsContract.isDocumentUri(this, uri))) {
                    return badSelection
                }
                val file = readPickedUri(uri, source, remainingBytes) ?: return badSelection
                remainingBytes -= file.getInt("sizeBytes")
                file
            }
            CommandOutcome.Success(AndroidMediaPickerAndShare.buildMediaPickResult(files))
        } catch (interrupted: InterruptedException) {
            throw interrupted
        } catch (_: Exception) {
            unavailable
        } finally {
            selection.abandoned = true
            captureUri?.let { revokeUriPermission(it, captureFlags) }
            captureFile?.delete()
        }
    }

    private fun readPickedUri(uri: Uri, source: String, maxBytes: Int): JSONObject? {
        val mimeType = contentResolver.getType(uri) ?: return null
        if (!AndroidMediaPickerAndShare.isMimeAllowed(mimeType)) return null
        val name = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        } ?: uri.lastPathSegment ?: "attachment"
        val bytes = contentResolver.openInputStream(uri)?.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8192)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                if (out.size() + read > maxBytes) return null
                out.write(buf, 0, read)
            }
            out.toByteArray()
        } ?: return null

        return AndroidMediaPickerAndShare.buildPickedFileJson(
            name = name,
            mimeType = mimeType,
            sizeBytes = bytes.size,
            base64Data = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP),
            source = source,
        )
    }

    private fun handlePrinterDiscover(payload: JSONObject): CommandOutcome {
        val probeAddress = payload.optString("probeAddress", "").takeIf { it.isNotBlank() && payload.optBoolean("includeNetwork", false) }
        val includeBluetooth = probeAddress == null && payload.optBoolean("includeBluetooth", true)
        if (includeBluetooth && payload.optBoolean("requestBluetoothPermission", false) &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            AndroidPrintingGateway.checkBluetoothPermissionState(applicationContext) != BridgeProtocol.PERMISSION_GRANTED
        ) {
            val latch = CountDownLatch(1)
            pendingBluetoothPermissionResult.set(latch)
            runOnUiThread {
                requestPermissions(
                    arrayOf(Manifest.permission.BLUETOOTH_CONNECT),
                    REQ_BLUETOOTH_PERMISSIONS,
                )
            }
            latch.await(15, TimeUnit.SECONDS)
        }
        val discovered = AndroidPrintingGateway.discoverPrinters(
            context = applicationContext,
            includeBluetooth = includeBluetooth,
            probeAddress = probeAddress,
            probeBluetoothId = payload.optString("probeBluetoothId", "").takeIf { it.isNotBlank() },
        )
        return CommandOutcome.Success(discovered)
    }

    private fun handlePrinterPrint(payload: JSONObject): CommandOutcome {
        val transport = payload.optString("transport", "")
        val targetAddress = payload.optString("address", payload.optString("targetAddress", ""))
        val dataBase64 = payload.optString("dataBase64", "")
        val jobName = payload.optString("jobName", "Bizamiz Print Job")
        val rawBytes = AndroidPrintingGateway.decodePrintPayload(dataBase64)
            ?: return CommandOutcome.Failure(BridgeProtocol.ERR_INVALID_PAYLOAD, "Invalid base64 print payload.")

        return when (transport) {
            "network_tcp" -> {
                val (host, port) = AndroidPrintingGateway.parseNetworkHostPort(targetAddress)
                    ?: return CommandOutcome.Failure(BridgeProtocol.ERR_INVALID_PAYLOAD, "Invalid network printer address.")
                val ok = AndroidPrintingGateway.sendRawTcp(host, port, rawBytes)
                if (ok) {
                    CommandOutcome.Success(
                        AndroidPrintingGateway.buildPrintResult(
                            printed = true,
                            transport = "network_tcp",
                            jobId = jobName,
                            bytesSent = rawBytes.size,
                        ),
                    )
                } else {
                    CommandOutcome.Failure(BridgeProtocol.ERR_NATIVE_FAILURE, "Network TCP print failed.")
                }
            }
            "bluetooth" -> {
                val ok = AndroidPrintingGateway.sendRawBluetooth(applicationContext, targetAddress, rawBytes)
                if (ok) {
                    CommandOutcome.Success(
                        AndroidPrintingGateway.buildPrintResult(
                            printed = true,
                            transport = "bluetooth",
                            jobId = jobName,
                            bytesSent = rawBytes.size,
                        ),
                    )
                } else {
                    CommandOutcome.Failure(BridgeProtocol.ERR_NATIVE_FAILURE, "Bluetooth print failed.")
                }
            }
            "system_print", "pdf_share" -> CommandOutcome.Failure(
                BridgeProtocol.ERR_UNSUPPORTED_CAPABILITY,
                "This Android build cannot deliver documents through this transport.",
            )
            else -> CommandOutcome.Failure(BridgeProtocol.ERR_INVALID_PAYLOAD, "Unsupported print transport.")
        }
    }

    private fun handleCallerIdSync(callerIdCache: CallerIdCache, payload: JSONObject): CommandOutcome {
        val businessId = payload.optString("businessId", "")
        val entriesArr = payload.optJSONArray("entries")
            ?: return CommandOutcome.Failure(BridgeProtocol.ERR_INVALID_PAYLOAD, "Missing callerId entries.")
        val parsedEntries = mutableListOf<CallerIdCache.CallerEntry>()
        for (i in 0 until entriesArr.length()) {
            val item = entriesArr.optJSONObject(i) ?: continue
            val customerId = item.optString("customerId", "")
            val displayName = item.optString("displayName", "")
            val phone = item.optString("phoneNormalized", "")
            if (customerId.isBlank() || displayName.isBlank() || phone.isBlank()) continue
            val tags = mutableListOf<String>()
            val tagsArr = item.optJSONArray("tags")
            if (tagsArr != null) {
                for (t in 0 until tagsArr.length()) {
                    val tag = tagsArr.optString(t, "")
                    if (tag.isNotBlank()) tags.add(tag)
                }
            }
            parsedEntries.add(
                CallerIdCache.CallerEntry(
                    customerId = customerId,
                    displayName = displayName,
                    phoneNormalized = phone,
                    organizationName = item.optString("organizationName", "").takeIf { it.isNotBlank() },
                    tags = tags,
                ),
            )
        }
        val syncedCount = callerIdCache.syncTenantEntries(
            businessId = businessId,
            entries = parsedEntries,
            syncedAtIso = utcNowIso(),
        )
        if (payload.optBoolean("requestRole", false) && !CallerIdCache.isCallScreeningRoleHeld(applicationContext)) {
            CallerIdCache.createRoleRequestIntent(applicationContext)?.let { roleIntent ->
                runOnUiThread {
                    @Suppress("DEPRECATION")
                    startActivityForResult(roleIntent, REQ_CALL_SCREENING_ROLE)
                }
            }
        }
        return CommandOutcome.Success(
            JSONObject()
                .put("businessId", businessId.trim())
                .put("roleHeld", CallerIdCache.isCallScreeningRoleHeld(applicationContext))
                .put("syncedCount", syncedCount),
        )
    }

    private fun isNetworkReachable(): Boolean {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return false
        val network = cm.activeNetwork ?: return false
        val capabilities = cm.getNetworkCapabilities(network) ?: return false
        return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    private fun showFallback(reason: String, url: String?) {
        startActivity(OfflineActivity.intent(this, reason, url))
        finish()
    }

    companion object {
        private const val REQ_POST_NOTIFICATIONS = 1001
        private const val REQ_BLUETOOTH_PERMISSIONS = 1002
        private const val REQ_CONFIRM_DEVICE_CREDENTIAL = 1003
        private const val REQ_PICK_MEDIA = 1004
        private const val REQ_CALL_SCREENING_ROLE = 1005

        private fun utcNowIso(): String =
            SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }.format(Date())
    }
}
