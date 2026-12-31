package com.openwa.artha.sim

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.random.Random

/**
 * The websocket to the Artha server. The messages are described in docs/sim-phone-protocol.md.
 * Everything here runs on the main thread.
 */
@SuppressLint("StaticFieldLeak") // the application's own context, which lives as long as this does
object Link {
    private const val TAG = "ArthaLink"
    private const val SOCKET_PATH = "/api/sim-phone/device"
    private const val MAX_WAIT_S = 60L
    private const val VOICE_CHECK_MS = 20_000L

    private val main = Handler(Looper.getMainLooper())
    private val http = OkHttpClient.Builder().pingInterval(40, TimeUnit.SECONDS).build()
    private lateinit var app: Context

    fun app(): Context = app
    lateinit var store: Store
        private set

    private var socket: WebSocket? = null
    private var attempts = 0
    private var current: Network? = null

    var isOnline = false
        private set

    /** Set when the server says this phone was removed there. */
    var wasRemoved = false
        private set

    /** Told whenever something shown on the screen or in the notification changes. */
    val watchers = mutableSetOf<() -> Unit>()

    fun init(context: Context) {
        app = context.applicationContext
        store = Store(app)
        // A new network is the moment to try again, whatever the waiting time was.
        app.getSystemService(ConnectivityManager::class.java)
            .registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    main.post {
                        // From Wi-Fi to mobile data the old connection is dead, though nobody has noticed yet.
                        if (network != current) drop()
                        current = network
                        HelperStart.again()
                        reconnect()
                    }
                }
            })
    }

    // ── pairing ──

    /** Turns the code into this phone's login. Calls back with null when it worked, else with what went wrong. */
    fun pair(server: String, code: String, name: String, done: (String?) -> Unit) {
        val body = JSONObject()
            .put("code", code)
            .put("name", name)
            .put("model", model())
            .put("androidVersion", Build.VERSION.RELEASE.take(20))
            .put("appVersion", BuildConfig.VERSION_NAME)
            .toString().toRequestBody("application/json".toMediaType())
        val request = Request.Builder().url("$server/api/sim-phone/pair").post(body).build()
        http.newCall(request).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                main.post { done(app.getString(R.string.no_server)) }
            }

            override fun onResponse(call: Call, response: Response) {
                val answer = runCatching { JSONObject(response.use { it.body.string() }) }.getOrDefault(JSONObject())
                main.post {
                    val token = answer.optString("token")
                    if (!response.isSuccessful || token.isEmpty()) {
                        done(answer.optString("message").ifEmpty { app.getString(R.string.no_server) })
                        return@post
                    }
                    wasRemoved = false
                    store.outbox.clear()
                    store.pair(server, token)
                    BridgeLog.add(app.getString(R.string.log_paired))
                    LinkService.start(app)
                    connect()
                    done(null)
                }
            }
        })
    }

    /**
     * Logs in with an Artha API key: asks the server for a pairing code with the key, then pairs with it. The key is
     * only in this function's variables and is not kept on the phone.
     */
    fun login(server: String, apiKey: String, name: String, done: (String?) -> Unit) {
        val body = JSONObject().put("server", server).toString().toRequestBody("application/json".toMediaType())
        val request = Request.Builder().url("$server/api/sim-phone/pair-codes").header("X-API-Key", apiKey).post(body).build()
        http.newCall(request).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                main.post { done(app.getString(R.string.no_server)) }
            }

            override fun onResponse(call: Call, response: Response) {
                val answer = runCatching { JSONObject(response.use { it.body.string() }) }.getOrDefault(JSONObject())
                val code = answer.optString("code")
                main.post {
                    when {
                        response.code == 401 -> done(app.getString(R.string.key_wrong))
                        response.code == 403 -> done(app.getString(R.string.key_no_sim))
                        !response.isSuccessful || code.isEmpty() ->
                            done(answer.optString("message").ifEmpty { app.getString(R.string.no_server) })
                        else -> pair(server, code, name, done)
                    }
                }
            }
        })
    }

    fun unpair() {
        agents = emptyList()
        aiCalls = null
        aiTalk.clear()
        briefs.clear()
        lists = null
        listPage = null
        listReplies.clear()
        aiReplies.clear()
        store.outbox.clear()
        store.unpair()
        drop()
        app.stopService(LinkService.intent(app))
        notifyChanged()
    }

    // ── connection ──

    fun connect() {
        val server = store.server ?: return
        val token = store.token ?: return
        if (socket != null) return
        main.removeCallbacks(retry)
        val request = Request.Builder().url(server + SOCKET_PATH).header("Authorization", "Bearer $token").build()
        socket = http.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                main.post { if (webSocket === socket) receive(text) }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                main.post { lost(webSocket) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.i(TAG, "Connection failed: ${t.javaClass.simpleName}")
                if (webSocket === socket && isOnline) BridgeLog.add(app.getString(R.string.log_lost))
                main.post { lost(webSocket) }
            }
        })
        notifyChanged()
    }

    private val retry = Runnable { connect() }

    private fun lost(which: WebSocket) {
        if (which !== socket) return
        drop()
        if (!store.isPaired) return
        val wait = minOf(MAX_WAIT_S, 1L shl minOf(attempts++, 6)) * 1000 + Random.nextLong(1000)
        main.removeCallbacks(retry)
        main.postDelayed(retry, wait)
        notifyChanged()
    }

    /** Starts afresh unless the connection works. */
    fun reconnect() {
        if (isOnline) return
        attempts = 0
        drop()
        connect()
    }

    private fun drop() {
        socket?.cancel()
        socket = null
        isOnline = false
        store.outbox.connectionLost()
    }

    fun notifyChanged() = watchers.toList().forEach { it() }

    // ── messages ──

    private fun receive(text: String) {
        val msg = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (msg.optString("type")) {
            "ready" -> {
                attempts = 0
                isOnline = true
                BridgeLog.add(app.getString(R.string.log_connected))
                sayHello()
                syncHistorySoon(3_000)
                main.removeCallbacks(watchVoice)
                watchVoice.run()
                pump()
                notifyChanged()
            }
            "unpaired" -> {
                wasRemoved = true
                unpair()
            }
            // An event the server cannot read would be refused for ever.
            "ack", "invalid" -> {
                store.outbox.remove(msg.optString("eventId"))
                pump()
            }
            "access" -> {
                store.aiAllowed = msg.optBoolean("aiCalling")
                if (!store.aiAllowed) agents = emptyList()
                notifyChanged()
            }
            "agents" -> {
                val list = msg.optJSONArray("agents") ?: JSONArray()
                agents = (0 until list.length()).map { list.getJSONObject(it) }.map {
                    Agent(it.getString("id"), it.optString("name"), it.optString("language"), it.optString("greeting"))
                }
                notifyChanged()
            }
            "aiCalls" -> {
                val list = msg.optJSONArray("calls") ?: JSONArray()
                aiCalls = (0 until list.length()).map { aiCallOf(list.getJSONObject(it)) }
                notifyChanged()
            }
            "aiCallDetail" -> {
                val call = msg.optJSONObject("call")
                val turns = call?.optJSONArray("turns") ?: JSONArray()
                aiTalk[msg.optString("id")] = (0 until turns.length()).map { turns.getJSONObject(it) }.map {
                    Turn(it.optString("who") == "ai", it.optString("text"))
                }
                notifyChanged()
            }
            "brief" -> {
                val number = msg.optString("number")
                briefs[digits(number)] = msg.optJSONObject("brief")?.let { b ->
                    Brief(
                        name = b.text("name"),
                        temperature = b.text("temperature"),
                        score = if (b.isNull("score")) null else b.optInt("score"),
                        lastAt = b.optLong("lastAt"),
                        byAi = b.optString("lastBy") == "ai",
                        last = b.text("last"),
                        reply = b.text("reply"),
                        nextStep = b.text("nextStep"),
                        callbackTime = b.text("callbackTime"),
                    )
                }
                notifyChanged()
            }
            "lists" -> {
                val list = msg.optJSONArray("lists") ?: JSONArray()
                lists = (0 until list.length()).map { list.getJSONObject(it) }.map { o ->
                    val counts = o.optJSONObject("counts") ?: JSONObject()
                    CallList(o.getString("id"), o.optString("name"), o.optInt("total"), counts.keys().asSequence().associateWith { counts.optInt(it) })
                }
                notifyChanged()
            }
            "listContacts" -> {
                val rows = msg.optJSONArray("contacts") ?: JSONArray()
                listPage = ListPage(
                    listId = msg.optString("listId"),
                    page = msg.optInt("page", 1),
                    total = msg.optInt("total"),
                    people = (0 until rows.length()).map { rows.getJSONObject(it) }.map { o ->
                        ListPerson(
                            id = o.getString("id"),
                            phone = o.optString("phone"),
                            name = o.text("name"),
                            company = o.text("company"),
                            about = o.text("about"),
                            status = o.optString("status", "new"),
                            score = if (o.isNull("score")) null else o.optInt("score"),
                            temperature = o.text("temperature"),
                            lastSummary = o.text("lastSummary"),
                            nextStep = o.text("nextStep"),
                            notes = o.text("notes"),
                            lastCallAt = if (o.isNull("lastCallAt")) null else o.optLong("lastCallAt"),
                        )
                    },
                )
                notifyChanged()
            }
            "listCallReply" -> {
                val error = if (msg.optBoolean("ok")) null else msg.optString("error").ifEmpty { "?" }
                listReplies.remove(msg.optString("requestId"))?.invoke(error, msg.optInt("queued"))
            }
            "aiCallReply" -> {
                val id = msg.optString("requestId")
                val error = if (msg.optBoolean("ok")) null else msg.optString("error").ifEmpty { "?" }
                BridgeLog.add(error?.let { app.getString(R.string.log_ai_refused, it) } ?: app.getString(R.string.log_ai_queued))
                aiReplies.remove(id)?.invoke(error)
            }
            "historyAck" -> {
                msg.optString("upTo").toLongOrNull()?.let { if (it > store.historyAck) store.historyAck = it }
                syncingHistory = false
                main.removeCallbacks(historyGaveUp)
                syncHistorySoon(HISTORY_GAP_MS)
            }
            "dial" -> command(msg) {
                BridgeLog.add(app.getString(R.string.log_dial, masked(msg.optString("number"))))
                Calls.dial(it, msg.getString("number"), slot(msg), msg.optString("sound").ifEmpty { null })
            }
            "send-sms" -> command(msg) {
                BridgeLog.add(app.getString(R.string.log_sms_asked, masked(msg.optString("number"))))
                Sms.send(app, it, msg.getString("number"), msg.getString("body"), slot(msg), fromDashboard = true)
            }
            "call-action" -> command(msg) {
                val sound = msg.optString("sound").ifEmpty { null }
                if (sound != null) BridgeLog.add(app.getString(R.string.log_ai_answers))
                Calls.act(msg.getString("deviceCallId"), msg.getString("action"), msg.optString("value"), sound)
            }
        }
    }

    private fun slot(msg: JSONObject): Int? = if (msg.has("simSlot")) msg.getInt("simSlot") else null

    /** Does what the server asked, and tells it when that was not possible. */
    private fun command(msg: JSONObject, work: (String) -> String?) {
        val id = msg.optString("commandId")
        val error = try {
            work(id)
        } catch (e: Exception) {
            Log.w(TAG, "Command ${msg.optString("type")} failed", e)
            "The phone could not do this (${e.javaClass.simpleName})"
        }
        if (error != null) {
            write(JSONObject().put("type", "refused").put("commandId", id).put("error", error.take(200)))
        }
    }

    /** Artha's voice for a call: `path` is on the server this phone is paired with, whatever the message says. */
    fun voice(path: String, over: () -> Unit): CallVoice? {
        val server = store.server?.takeIf { path.startsWith("/api/") }
        if (server == null) over()
        return server?.let { CallVoice(http, it + path, over) }
    }

    /** The call sound helper is no part of the app: look whether it runs, tell the server, and start it where allowed. */
    private val watchVoice = object : Runnable {
        override fun run() {
            if (!isOnline) return
            main.postDelayed(this, VOICE_CHECK_MS)
            thread {
                val ready = CallVoice.isReady()
                main.post {
                    if (ready == voiceReady) return@post
                    voiceReady = ready
                    BridgeLog.add(app.getString(if (ready) R.string.log_voice_ready else R.string.log_voice_stopped))
                    sayHello()
                    notifyChanged()
                }
                HelperStart.keep(app, ready)
            }
        }
    }

    /** The call sound helper runs, so Artha can talk on calls. */
    var voiceReady = false
        private set

    /** What this phone is and may do. Sent again whenever a permission changes. */
    fun sayHello() {
        if (!isOnline) return
        val open = Calls.live.map { it.id } + store.outbox.openCalls()
        write(
            JSONObject()
                .put("type", "hello")
                .put("appVersion", BuildConfig.VERSION_NAME)
                .put("androidVersion", Build.VERSION.RELEASE.take(20))
                .put("model", model())
                .put("sims", JSONArray(Sims.list(app).map { JSONObject().put("slot", it.slot).put("label", it.label) }))
                .put("canControlCalls", Access.canControlCalls(app))
                .put("canSendSms", Access.canSendSms(app))
                .put("canCarrySound", voiceReady)
                .put("openCalls", JSONArray(open.distinct().takeLast(10)))
                .put("at", System.currentTimeMillis()),
        )
    }

    /** Keeps the event until the server has it. */
    fun report(event: JSONObject) {
        if (!store.isPaired) return
        store.outbox.add(event.put("eventId", UUID.randomUUID().toString()))
        pump()
    }

    private fun pump() {
        if (isOnline) store.outbox.next().forEach(::write)
    }

    private fun write(msg: JSONObject) {
        socket?.send(msg.toString())
    }

    private fun model() = "${Build.MANUFACTURER} ${Build.MODEL}".take(80)

    // ── the app's own AI calls ──

    data class Agent(val id: String, val name: String, val language: String, val greeting: String)

    /** The agents that call from this phone, as the server last said. */
    var agents: List<Agent> = emptyList()
        private set

    private val aiReplies = HashMap<String, (String?) -> Unit>()

    /** Asks the server to start an AI call. `done` gets null when it is queued, else why not. */
    fun startAiCall(agentId: String, number: String, name: String, greeting: String, briefing: String, done: (String?) -> Unit) {
        if (!isOnline) return done(app.getString(R.string.not_connected))
        val id = UUID.randomUUID().toString()
        aiReplies[id] = done
        val msg = JSONObject().put("type", "aiCall").put("requestId", id).put("agentId", agentId).put("number", number)
        if (name.isNotBlank()) msg.put("name", name.trim())
        if (greeting.isNotBlank()) msg.put("greeting", greeting.trim())
        if (briefing.isNotBlank()) msg.put("briefing", briefing.trim())
        write(msg)
        main.postDelayed({ aiReplies.remove(id)?.invoke(app.getString(R.string.ai_no_reply)) }, 15_000)
    }

    /** One AI call on this phone, as Artha analysed it. */
    data class AiCallItem(
        val id: String,
        val number: String,
        val name: String?,
        val at: Long,
        val seconds: Int,
        val incoming: Boolean,
        val status: String,
        val temperature: String?,
        val score: Int?,
        val lead: Boolean,
        val summary: String?,
        val nextStep: String?,
        val need: String?,
        val callbackTime: String?,
    )

    data class Turn(val byAi: Boolean, val text: String)

    /** The newest AI calls, or null until Artha sent them. */
    var aiCalls: List<AiCallItem>? = null
        private set

    /** The conversation of each call opened, by call id. */
    val aiTalk = HashMap<String, List<Turn>>()

    private fun JSONObject.text(key: String) = if (isNull(key)) null else optString(key).ifBlank { null }

    private fun aiCallOf(o: JSONObject) = AiCallItem(
        id = o.getString("id"),
        number = o.optString("number"),
        name = o.text("name"),
        at = o.optLong("at"),
        seconds = o.optInt("seconds"),
        incoming = o.optBoolean("incoming"),
        status = o.optString("status"),
        temperature = o.text("temperature"),
        score = if (o.isNull("score")) null else o.optInt("score"),
        lead = o.optBoolean("lead"),
        summary = o.text("summary"),
        nextStep = o.text("nextStep"),
        need = o.text("need"),
        callbackTime = o.text("callbackTime"),
    )

    /** What Artha knows of the last talk with a number, for the call screen. */
    data class Brief(
        val name: String?,
        val temperature: String?,
        val score: Int?,
        val lastAt: Long,
        val byAi: Boolean,
        val last: String?,
        val reply: String?,
        val nextStep: String?,
        val callbackTime: String?,
    )

    /** By the number's last 10 digits; null once Artha said it knows nothing. */
    private val briefs = HashMap<String, Brief?>()

    private fun digits(number: String) = number.filter(Char::isDigit).takeLast(10)

    /** Asks Artha about the last talk with this number; the answer comes as a change. */
    fun askBrief(number: String) {
        if (digits(number).length < 10 || !isOnline) return
        write(JSONObject().put("type", "brief").put("number", number.take(30)))
    }

    /** Artha's answer, or until it comes, the newest AI call with this number that this phone has. */
    fun briefFor(number: String): Brief? {
        val key = digits(number)
        if (key.length < 10) return null
        if (briefs.containsKey(key)) return briefs[key]
        val call = aiCalls?.firstOrNull { digits(it.number) == key && it.summary != null } ?: return null
        return Brief(call.name, call.temperature, call.score, call.at, true, call.summary, null, call.nextStep, call.callbackTime)
    }

    /** Artha answered that it has no talk with this number. */
    fun knowsNothing(number: String) = digits(number).let { briefs.containsKey(it) && briefs[it] == null }

    /** How a call the person talked on went, sent in turn after the call's own events. */
    fun sendCallNote(deviceCallId: String, reply: String, note: String) {
        val event = JSONObject().put("type", "callNote").put("deviceCallId", deviceCallId).put("reply", reply)
        if (note.isNotBlank()) event.put("note", note.trim().take(1000))
        report(event)
    }

    fun askAiCalls() {
        if (isOnline && store.aiAllowed) write(JSONObject().put("type", "aiCalls"))
    }

    fun askAiCallDetail(id: String) {
        if (isOnline) write(JSONObject().put("type", "aiCallDetail").put("id", id))
    }

    // ── call lists (plan 030) ──

    data class CallList(val id: String, val name: String, val total: Int, val counts: Map<String, Int>)

    data class ListPerson(
        val id: String,
        val phone: String,
        val name: String?,
        val company: String?,
        val about: String?,
        val status: String,
        val score: Int?,
        val temperature: String?,
        val lastSummary: String?,
        val nextStep: String?,
        val notes: String?,
        val lastCallAt: Long?,
    )

    data class ListPage(val listId: String, val page: Int, val total: Int, val people: List<ListPerson>)

    /** The newest lists, or null until Artha sent them. */
    var lists: List<CallList>? = null
        private set

    /** The page of the list last asked for. */
    var listPage: ListPage? = null
        private set

    private val listReplies = HashMap<String, (String?, Int) -> Unit>()

    fun askLists() {
        if (isOnline) write(JSONObject().put("type", "lists"))
    }

    fun askListPage(listId: String, status: String?, page: Int) {
        if (!isOnline) return
        val msg = JSONObject().put("type", "listContacts").put("listId", listId).put("page", page)
        status?.let { msg.put("status", it) }
        write(msg)
    }

    /** A change to a person, kept until Artha has it. */
    fun updatePerson(listId: String, personId: String, status: String?, notes: String?) {
        val event = JSONObject().put("type", "contactUpdate").put("listId", listId).put("contactId", personId)
        status?.let { event.put("status", it) }
        notes?.let { event.put("notes", it.take(1000)) }
        report(event)
    }

    /** AI-calls a list; `done` gets null and how many were queued, or why not. */
    fun callList(listId: String, agentId: String, onlyNew: Boolean, done: (String?, Int) -> Unit) {
        if (!isOnline) return done(app.getString(R.string.not_connected), 0)
        val id = UUID.randomUUID().toString()
        listReplies[id] = done
        write(
            JSONObject().put("type", "listCall").put("requestId", id).put("listId", listId).put("agentId", agentId)
                .put("consentConfirmed", true).put("only", if (onlyNew) "new" else "not_done"),
        )
        main.postDelayed({ listReplies.remove(id)?.invoke(app.getString(R.string.ai_no_reply), 0) }, 20_000)
    }

    /** Sends a file picked on the phone to Artha as a new list; `done` gets null and how many people, or why not. */
    fun uploadList(bytes: ByteArray, fileName: String, mime: String?, name: String, done: (String?, Int) -> Unit) {
        val server = store.server
        val token = store.token
        if (server == null || token == null) return done(app.getString(R.string.pair_first), 0)
        val type = (mime ?: "application/octet-stream").toMediaType()
        val body = okhttp3.MultipartBody.Builder().setType(okhttp3.MultipartBody.FORM)
            .addFormDataPart("name", name.take(150))
            .addFormDataPart("file", fileName, bytes.toRequestBody(type))
            .build()
        val request = Request.Builder().url("$server/api/sim-phone/device/lists").header("Authorization", "Bearer $token").post(body).build()
        http.newCall(request).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                main.post { done(app.getString(R.string.no_server), 0) }
            }

            override fun onResponse(call: Call, response: Response) {
                val answer = runCatching { JSONObject(response.use { it.body.string() }) }.getOrDefault(JSONObject())
                main.post {
                    if (response.isSuccessful) done(null, answer.optInt("added"))
                    else done(answer.optString("message").ifEmpty { app.getString(R.string.no_server) }, 0)
                }
            }
        })
    }

    // ── the call history, to Artha ──

    private const val HISTORY_GAP_MS = 2_500L
    private var syncingHistory = false
    private val historyGaveUp = Runnable { syncingHistory = false }
    private val historyNow = Runnable { syncHistory() }

    /** Sends the calls Artha does not have yet, 100 at a time, after `ms`. */
    fun syncHistorySoon(ms: Long) {
        main.removeCallbacks(historyNow)
        main.postDelayed(historyNow, ms)
    }

    private fun syncHistory() {
        if (!isOnline || syncingHistory || !CallHistory.allowed(app)) return
        syncingHistory = true
        val after = store.historyAck
        thread {
            val rows = CallHistory.since(app, after, 100)
            val slots = rows.mapNotNull { it.accountId }.distinct().associateWith { id ->
                Sims.slotOf(app, Sims.accounts(app).find { it.id == id })
            }
            val entries = rows.mapNotNull { CallHistory.entry(it, it.accountId?.let(slots::get)) }
            main.post {
                when {
                    rows.isEmpty() -> syncingHistory = false
                    // Only kinds Artha does not keep: nothing to send, but go past them.
                    entries.isEmpty() -> {
                        store.historyAck = rows.last().id
                        syncingHistory = false
                        syncHistorySoon(0)
                    }
                    else -> {
                        write(JSONObject().put("type", "history").put("entries", JSONArray(entries)))
                        main.postDelayed(historyGaveUp, 30_000)
                    }
                }
            }
        }
    }
}
