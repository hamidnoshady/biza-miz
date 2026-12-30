package com.bizamiz.android.printing

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Base64
import com.bizamiz.android.bridge.BridgeProtocol
import org.json.JSONArray
import org.json.JSONObject
import java.net.InetSocketAddress
import java.net.Socket
import java.util.UUID
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.io.Closeable

/**
 * Android printing gateway for Bizamiz (issue #884).
 *
 * Supports:
 * - Configured TCP/IP thermal printer targets (`network_tcp`)
 * - Paired Bluetooth SPP thermal receipt/label printers (`bluetooth`)
 *
 * Do not discover system print or PDF share until those transports can deliver bytes.
 *
 * Bluetooth permissions (`BLUETOOTH_CONNECT` on API 31+, `BLUETOOTH` on API <= 30)
 * are checked ONLY when Bluetooth discovery or printing is requested.
 */
object AndroidPrintingGateway {

    private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    private const val PRINT_TIMEOUT_MS = 5_000
    private const val PROBE_TIMEOUT_MS = 2_000
    private val socketDeadlines = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }

    private fun <T : Closeable> withSocketDeadline(socket: T, timeoutMs: Int, block: (T) -> Unit): Boolean {
        return try {
            socket.use {
                val deadline = socketDeadlines.schedule(Runnable { runCatching { it.close() } }, timeoutMs.toLong(), TimeUnit.MILLISECONDS)
                try {
                    block(it)
                    if (!deadline.cancel(false)) return false
                    true
                } finally {
                    deadline.cancel(false)
                }
            }
        } catch (_: Exception) {
            false
        }
    }

    fun checkBluetoothPermissionState(context: Context): String {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val granted = context.checkSelfPermission(
                Manifest.permission.BLUETOOTH_CONNECT,
            ) == PackageManager.PERMISSION_GRANTED
            if (granted) BridgeProtocol.PERMISSION_GRANTED else BridgeProtocol.PERMISSION_NOT_DETERMINED
        } else {
            val granted = context.checkSelfPermission(
                Manifest.permission.BLUETOOTH,
            ) == PackageManager.PERMISSION_GRANTED
            if (granted) BridgeProtocol.PERMISSION_GRANTED else BridgeProtocol.PERMISSION_DENIED
        }
    }

    @SuppressLint("MissingPermission")
    fun discoverPrinters(
        context: Context,
        includeBluetooth: Boolean = false,
        probeAddress: String? = null,
        probeBluetoothId: String? = null,
    ): JSONObject {
        val printers = JSONArray()
        if (probeAddress != null) {
            val endpoint = parseNetworkHostPort(probeAddress)
            if (endpoint != null) {
                val (host, port) = endpoint
                val online = withSocketDeadline(Socket(), PROBE_TIMEOUT_MS) { it.connect(InetSocketAddress(host, port), PROBE_TIMEOUT_MS) }
                printers.put(JSONObject().put("id", "probe:$probeAddress").put("name", probeAddress)
                    .put("transport", "network_tcp").put("address", probeAddress).put("paperWidthMm", 80).put("online", online))
            }
        }

        val btPermState = checkBluetoothPermissionState(context)
        if (includeBluetooth && btPermState == BridgeProtocol.PERMISSION_GRANTED) {
            try {
                val btManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
                val adapter = btManager?.adapter
                val bonded = adapter?.bondedDevices.orEmpty()
                for (device in bonded) {
                    if (printers.length() >= 32) break
                    val addr = device.address ?: continue
                    val id = "bt:$addr"
                    if (probeBluetoothId != null && !id.equals(probeBluetoothId, ignoreCase = true)) continue
                    val online = probeBluetoothId != null && runCatching {
                        withSocketDeadline(device.createRfcommSocketToServiceRecord(SPP_UUID), PROBE_TIMEOUT_MS) { it.connect() }
                    }.getOrDefault(false)
                    val name = device.name?.takeIf { it.isNotBlank() } ?: "چاپگر بلوتوث ($addr)"
                    printers.put(
                        JSONObject()
                            .put("id", if (probeBluetoothId != null) "probe:$probeBluetoothId" else id)
                            .put("name", name.take(128))
                            .put("transport", "bluetooth")
                            .put("address", addr)
                            .put("paperWidthMm", 80)
                            .put("online", online),
                    )
                }
            } catch (_: SecurityException) {
                // Bluetooth permission revoked at runtime; omit paired devices safely.
            }
        }

        return JSONObject()
            .put("printers", printers)
            .put("bluetoothPermission", btPermState)
    }

    fun decodePrintPayload(dataBase64: String): ByteArray? {
        if (dataBase64.isBlank() || dataBase64.length > 10 * 1024 * 1024) return null
        return try {
            Base64.decode(dataBase64, Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    fun parseNetworkHostPort(address: String?): Pair<String, Int>? {
        if (address.isNullOrBlank()) return null
        val trimmed = address.trim()
        val colon = trimmed.lastIndexOf(':')
        val host = if (colon > 0) trimmed.substring(0, colon) else trimmed
        val port = if (colon > 0) (trimmed.substring(colon + 1).toIntOrNull() ?: return null) else 9100
        if (host.isBlank() || host.length > 253 || host.contains(':') || host.any { it.isWhitespace() } || port !in 1..65535) return null
        return host to port
    }

    fun sendRawTcp(host: String, port: Int, bytes: ByteArray, timeoutMs: Int = PRINT_TIMEOUT_MS): Boolean {
        if (bytes.isEmpty() || timeoutMs <= 0) return false
        return withSocketDeadline(Socket(), timeoutMs) { socket ->
            socket.connect(InetSocketAddress(host, port), timeoutMs)
            socket.getOutputStream().write(bytes)
            socket.getOutputStream().flush()
        }
    }

    @SuppressLint("MissingPermission")
    fun sendRawBluetooth(context: Context, macAddress: String, bytes: ByteArray): Boolean {
        if (checkBluetoothPermissionState(context) != BridgeProtocol.PERMISSION_GRANTED) return false
        val cleanMac = macAddress.removePrefix("bt:").trim()
        if (cleanMac.isEmpty() || bytes.isEmpty()) return false
        return try {
            val btManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
            val adapter = btManager?.adapter ?: return false
            val device = adapter.bondedDevices.orEmpty().firstOrNull { it.address.equals(cleanMac, ignoreCase = true) } ?: return false
            withSocketDeadline(device.createRfcommSocketToServiceRecord(SPP_UUID), PRINT_TIMEOUT_MS) { socket ->
                socket.connect()
                socket.outputStream.write(bytes)
                socket.outputStream.flush()
            }
        } catch (_: Exception) {
            false
        }
    }

    fun buildPrintResult(
        printed: Boolean,
        transport: String,
        jobId: String,
        bytesSent: Int,
    ): JSONObject =
        JSONObject()
            .put("printed", printed)
            .put("transport", transport)
            .put("jobId", jobId.take(128))
            .put("bytesSent", bytesSent.coerceAtLeast(0))
}
