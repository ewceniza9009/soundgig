package com.soundgig.app

import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/** Local Wi-Fi gig exchange endpoint. This class is control-plane only. */
internal class LocalSyncServer {
    companion object {
        const val MAX_BACKUP_BYTES = 2 * 1024 * 1024
        private const val MAX_HEADER_BYTES = 16 * 1024
        private const val IO_TIMEOUT_MS = 5_000
    }

    private val random = SecureRandom()
    private val running = AtomicBoolean(false)
    private val lock = Any()
    @Volatile private var listener: ServerSocket? = null
    @Volatile private var pin = ""
    @Volatile private var token = ""
    @Volatile private var localBackup: String? = null
    @Volatile private var pendingBackup: String? = null
    @Volatile private var attempts = 0

    fun start(): JSONObject = synchronized(lock) {
        if (running.get()) return info(true)
        val server = ServerSocket(0, 8, InetAddress.getByName("0.0.0.0"))
        server.soTimeout = 500
        listener = server
        pin = (100_000 + random.nextInt(900_000)).toString()
        token = ByteArray(32).also(random::nextBytes).joinToString("") { "%02x".format(it) }
        attempts = 0
        running.set(true)
        thread(name = "soundgig-local-sync", isDaemon = true) {
            while (running.get()) {
                try {
                    val client = server.accept()
                    thread(name = "soundgig-local-sync-peer", isDaemon = true) { serve(client) }
                } catch (_: java.net.SocketTimeoutException) {
                    // Poll the stop flag while the listener is idle.
                } catch (_: Exception) {
                    if (running.get()) stop()
                }
            }
        }
        info(true)
    }

    fun stop() = synchronized(lock) {
        running.set(false)
        runCatching { listener?.close() }
        listener = null
        pin = ""
        token = ""
        localBackup = null
        pendingBackup = null
    }

    fun status(): JSONObject = synchronized(lock) { info(false) }

    fun setLocalBackup(json: String): Boolean {
        if (json.toByteArray(Charsets.UTF_8).size > MAX_BACKUP_BYTES) return false
        val parsed = runCatching { JSONObject(json) }.getOrNull() ?: return false
        if (parsed.optString("schema") != "soundgig-full-gig-backup-v1" || parsed.optJSONObject("data") == null) return false
        localBackup = json
        return true
    }

    fun takePendingBackup(): String? = synchronized(lock) {
        val result = pendingBackup
        pendingBackup = null
        result
    }

    fun pair(baseUrl: String, enteredPin: String): String? {
        if (!enteredPin.matches(Regex("\\d{6}"))) return null
        val uri = validatedPeerUri(baseUrl) ?: return null
        return request(uri, "POST", "/pair", mapOf("X-SG-PIN" to enteredPin), null)
            ?.let {
                runCatching { JSONObject(it).optString("token") }
                    .getOrNull()
                    ?.takeIf { token -> token.matches(Regex("[0-9a-fA-F]{64}")) }
            }
    }

    fun fetch(baseUrl: String, peerToken: String): String? {
        if (!isValidToken(peerToken)) return null
        val uri = validatedPeerUri(baseUrl) ?: return null
        return request(uri, "GET", "/backup", mapOf("X-SG-TOKEN" to peerToken), null)
    }

    fun send(baseUrl: String, peerToken: String, backup: String): Boolean {
        if (!isValidToken(peerToken) || backup.toByteArray(Charsets.UTF_8).size > MAX_BACKUP_BYTES) return false
        val parsed = runCatching { JSONObject(backup) }.getOrNull() ?: return false
        if (parsed.optString("schema") != "soundgig-full-gig-backup-v1") return false
        val uri = validatedPeerUri(baseUrl) ?: return false
        return request(uri, "POST", "/backup", mapOf("X-SG-TOKEN" to peerToken), backup) != null
    }

    private fun info(includePin: Boolean): JSONObject {
        val server = listener
        val address = if (server == null || !running.get()) "" else "http://${localAddress()}:${server.localPort}"
        val result = JSONObject().put("ok", true).put("running", running.get()).put("url", address)
        if (includePin && pin.isNotEmpty()) result.put("pin", pin)
        return result
    }

    private fun localAddress(): String {
        return try {
            val all = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
                .filter { it.isUp && !it.isLoopback }
                .flatMap { it.inetAddresses?.toList().orEmpty() }
                .filterIsInstance<Inet4Address>()
                .filter { it.isSiteLocalAddress }
            (all.firstOrNull { it.hostAddress?.startsWith("192.168.") == true }
                ?: all.firstOrNull { it.hostAddress?.startsWith("10.") == true }
                ?: all.firstOrNull())?.hostAddress ?: "127.0.0.1"
        } catch (_: Exception) {
            "127.0.0.1"
        }
    }

    private fun serve(socket: Socket) {
        socket.use { peer ->
            peer.soTimeout = IO_TIMEOUT_MS
            if (!isPrivateAddress(peer.inetAddress)) return
            val input = BufferedInputStream(peer.getInputStream())
            val output = BufferedOutputStream(peer.getOutputStream())
            val headerBytes = ArrayList<Byte>(1024)
            var matched = 0
            val end = byteArrayOf(13, 10, 13, 10)
            while (headerBytes.size < MAX_HEADER_BYTES && matched < end.size) {
                val byte = input.read()
                if (byte < 0) return
                headerBytes.add(byte.toByte())
                matched = if (byte.toByte() == end[matched]) matched + 1 else if (byte.toByte() == end[0]) 1 else 0
            }
            if (matched != end.size) return respond(output, 413, "header too large")
            val headerText = headerBytes.toByteArray().toString(Charsets.ISO_8859_1)
            val lines = headerText.split("\r\n")
            val request = lines.firstOrNull()?.split(" ") ?: return respond(output, 400, "bad request")
            if (request.size < 2) return respond(output, 400, "bad request")
            val method = request[0]
            val path = request[1].substringBefore('?')
            val headers = lines.drop(1).mapNotNull { line ->
                val index = line.indexOf(':')
                if (index <= 0) null else line.substring(0, index).trim().lowercase() to line.substring(index + 1).trim()
            }.toMap()
            val length = headers["content-length"]?.toIntOrNull() ?: 0
            if (length < 0 || length > MAX_BACKUP_BYTES) return respond(output, 413, "payload too large")
            val body = ByteArray(length)
            var offset = 0
            while (offset < length) {
                val count = input.read(body, offset, length - offset)
                if (count < 0) return respond(output, 400, "incomplete body")
                offset += count
            }
            when {
                method == "POST" && path == "/pair" -> {
                    val supplied = headers["x-sg-pin"] ?: ""
                    synchronized(lock) { attempts += 1 }
                    if (attempts > 12 || supplied != pin || !running.get()) respond(output, 401, "pairing rejected")
                    else respond(output, 200, JSONObject().put("token", token).toString(), "application/json")
                }
                headers["x-sg-token"] != token || token.isEmpty() -> respond(output, 401, "unauthorized")
                method == "GET" && path == "/backup" -> {
                    val backup = localBackup
                    if (backup == null) respond(output, 404, "no backup available")
                    else respond(output, 200, backup, "application/json")
                }
                method == "POST" && path == "/backup" -> {
                    val json = body.toString(Charsets.UTF_8)
                    val valid = runCatching {
                        val parsed = JSONObject(json)
                        parsed.optString("schema") == "soundgig-full-gig-backup-v1" && parsed.optJSONObject("data") != null
                    }.getOrDefault(false)
                    if (!valid) respond(output, 400, "invalid backup")
                    else {
                        pendingBackup = json
                        respond(output, 200, "{\"ok\":true}", "application/json")
                    }
                }
                else -> respond(output, 404, "not found")
            }
        }
    }

    private fun respond(output: BufferedOutputStream, status: Int, body: String, contentType: String = "text/plain; charset=utf-8") {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val label = when (status) { 200 -> "OK"; 400 -> "Bad Request"; 401 -> "Unauthorized"; 404 -> "Not Found"; 413 -> "Payload Too Large"; else -> "Error" }
        val header = "HTTP/1.1 $status $label\r\nContent-Type: $contentType\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n"
        output.write(header.toByteArray(Charsets.ISO_8859_1))
        output.write(bytes)
        output.flush()
    }

    private fun isPrivateAddress(address: InetAddress): Boolean =
        address.isLoopbackAddress || address.isSiteLocalAddress || address.isLinkLocalAddress

    internal fun isValidToken(value: String): Boolean = value.matches(Regex("[0-9a-fA-F]{64}"))

    private fun validatedPeerUri(baseUrl: String): URI? = runCatching {
        val uri = URI(baseUrl.trim())
        if (uri.scheme != "http" || uri.userInfo != null || uri.query != null || uri.fragment != null || uri.path !in listOf("", "/")) return null
        val host = uri.host ?: return null
        val address = InetAddress.getByName(host)
        if (!isPrivateAddress(address) || uri.port !in 1..65535) return null
        uri
    }.getOrNull()

    private fun request(uri: URI, method: String, path: String, headers: Map<String, String>, body: String?): String? = runCatching {
        Socket().use { socket ->
            socket.connect(java.net.InetSocketAddress(uri.host, uri.port), IO_TIMEOUT_MS)
            socket.soTimeout = IO_TIMEOUT_MS
            val output = BufferedOutputStream(socket.getOutputStream())
            val bytes = body?.toByteArray(Charsets.UTF_8) ?: ByteArray(0)
            val head = buildString {
                append("$method $path HTTP/1.1\r\nHost: ${uri.host}:${uri.port}\r\nConnection: close\r\n")
                headers.forEach { (name, value) -> append("$name: $value\r\n") }
                if (body != null) append("Content-Type: application/json\r\nContent-Length: ${bytes.size}\r\n")
                append("\r\n")
            }
            output.write(head.toByteArray(Charsets.ISO_8859_1))
            output.write(bytes)
            output.flush()
            val input = BufferedInputStream(socket.getInputStream())
            val responseBuffer = java.io.ByteArrayOutputStream(8 * 1024)
            val chunk = ByteArray(8 * 1024)
            val responseLimit = MAX_BACKUP_BYTES + MAX_HEADER_BYTES
            while (true) {
                val count = input.read(chunk)
                if (count < 0) break
                if (responseBuffer.size() + count > responseLimit) return null
                responseBuffer.write(chunk, 0, count)
            }
            val response = responseBuffer.toByteArray()
            val separator = response.toString(Charsets.ISO_8859_1).indexOf("\r\n\r\n")
            if (separator < 0) return null
            val responseHead = response.copyOfRange(0, separator).toString(Charsets.ISO_8859_1)
            if (!responseHead.startsWith("HTTP/1.1 200")) return null
            response.copyOfRange(separator + 4, response.size).toString(Charsets.UTF_8)
        }
    }.getOrNull()
}
