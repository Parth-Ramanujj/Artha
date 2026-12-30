package com.openwa.artha.sim

import android.util.Base64
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Lets Artha talk on one call: carries sound between the call sound helper (CallSound) and the server, which speaks
 * the messages of the dashboard's test call. `over` is called once, on any thread, when either end is gone.
 */
class CallVoice(http: OkHttpClient, url: String, private val over: () -> Unit) {
    private val helper = Socket()
    private val toHelper = Executors.newSingleThreadExecutor()
    private val open = AtomicBoolean(true)
    private val server: WebSocket

    init {
        server = http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                Thread({ listen(webSocket) }, "call-voice").start()
            }

            override fun onMessage(webSocket: WebSocket, text: String) = say(JSONObject(text))

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = close()

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.i(TAG, "Sound connection failed: ${t.javaClass.simpleName}")
                close()
            }
        })
    }

    /** From the call to the server, until either is gone. */
    private fun listen(webSocket: WebSocket) {
        try {
            helper.connect(address(), CONNECT_MS)
            helper.tcpNoDelay = true
            send(CallSound.CLEAR) // the helper opens the sound of the call on the first word
            webSocket.send("""{"type":"start"}""") // only now does the server start to talk
            val input = DataInputStream(helper.getInputStream().buffered())
            while (open.get()) {
                val type = input.readUnsignedByte()
                val data = ByteArray(input.readUnsignedShort()).also(input::readFully)
                val message = when (type) {
                    CallSound.SOUND ->
                        JSONObject().put("type", "audio").put("audio", Base64.encodeToString(data, Base64.NO_WRAP))
                    else -> JSONObject().put("type", "mark").put("name", String(data))
                }
                webSocket.send(message.toString())
            }
        } catch (e: IOException) {
            if (open.get()) Log.i(TAG, "The helper stopped: ${e.message}")
        }
        close()
    }

    private fun say(message: JSONObject) {
        if (!open.get()) return
        when (message.optString("type")) {
            "audio" -> {
                val sound = Base64.decode(message.getString("audio"), Base64.DEFAULT)
                toHelper.execute {
                    for (from in sound.indices step MAX_FRAME) {
                        send(CallSound.SOUND, sound.copyOfRange(from, minOf(from + MAX_FRAME, sound.size)))
                    }
                }
            }
            "mark" -> toHelper.execute { send(CallSound.MARK, message.getString("name").toByteArray()) }
            "clear" -> toHelper.execute { send(CallSound.CLEAR) }
            "hangup" -> close()
        }
    }

    private val output by lazy { DataOutputStream(helper.getOutputStream().buffered()) }

    private fun send(type: Int, data: ByteArray = ByteArray(0)) {
        if (!open.get()) return
        try {
            output.writeByte(type)
            output.writeShort(data.size)
            output.write(data)
            output.flush()
        } catch (e: IOException) {
            close()
        }
    }

    fun close() {
        if (!open.getAndSet(false)) return
        server.send("""{"type":"hangup"}""") // a close alone can get lost on the way through a hosting company
        server.close(1000, null)
        toHelper.shutdown()
        runCatching { helper.close() }
        over()
    }

    companion object {
        private const val TAG = "ArthaVoice"
        private const val MAX_FRAME = 32_000
        private const val CONNECT_MS = 2000
        private fun address() = InetSocketAddress(InetAddress.getLoopbackAddress(), CallSound.PORT)

        /** Whether the helper runs on this phone right now. Not for the main thread. */
        fun isReady(): Boolean = try {
            Socket().use { it.connect(address(), CONNECT_MS) }
            true
        } catch (_: IOException) {
            false
        }
    }
}
