package com.openwa.artha.sim

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.telephony.SmsManager
import android.telephony.SmsMessage
import android.telephony.SubscriptionManager
import org.json.JSONObject

/** Sends the SMS the dashboard asks for. This app has no permission to read any. */
object Sms {
    /** Parts still without a result, and whether one failed, by message and kind of result. */
    private class Parts(var waiting: Int, var error: String? = null)

    private val open = HashMap<String, Parts>()
    const val OWN = "own-"

    /** Answers with the reason when it cannot even try. Ids of the SMS tab start with `own-`: the server never hears of them. */
    fun send(context: Context, commandId: String, number: String, body: String, slot: Int?, fromDashboard: Boolean): String? {
        if (!Access.canSendSms(context)) return "Artha SIM may not send SMS on this phone"
        val sims = Sims.list(context)
        val subscription = when {
            slot != null -> sims.find { it.slot == slot }?.subscriptionId ?: return "There is no such SIM in this phone"
            else -> SubscriptionManager.getDefaultSmsSubscriptionId()
                .takeIf { it != SubscriptionManager.INVALID_SUBSCRIPTION_ID } ?: sims.firstOrNull()?.subscriptionId
        }
        val manager = managerFor(context, subscription)
        val parts = manager.divideMessage(body)
        for (kind in listOf("sent", "delivered")) open["$kind/$commandId"] = Parts(parts.size)
        fun results(kind: String) = ArrayList(parts.indices.map { SmsReceiver.intent(context, kind, commandId, it) })
        manager.sendMultipartTextMessage(number, null, parts, results("sent"), results("delivered"))
        Link.store.sentSms.add(SentSms.Item(commandId, number, body, System.currentTimeMillis(), "sending", fromDashboard))
        Link.notifyChanged()
        return null
    }

    @Suppress("DEPRECATION") // the older way for Android 10 and 11
    private fun managerFor(context: Context, subscription: Int?): SmsManager =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val manager = context.getSystemService(SmsManager::class.java)
            if (subscription == null) manager else manager.createForSubscriptionId(subscription)
        } else {
            if (subscription == null) SmsManager.getDefault() else SmsManager.getSmsManagerForSubscriptionId(subscription)
        }

    /** One part has its result; the server hears of it when all have. */
    fun result(kind: String, commandId: String, error: String?) {
        // Unknown after a restart of the app: then this part speaks for the message.
        val parts = open["$kind/$commandId"] ?: Parts(1)
        parts.waiting--
        parts.error = parts.error ?: error
        if (parts.waiting > 0) return
        open.remove("$kind/$commandId")
        val state = if (parts.error == null) kind else "failed"
        Link.store.sentSms.update(commandId, state)
        if (state != "delivered") {
            val number = Link.store.sentSms.items.find { it.id == commandId }?.number.orEmpty()
            BridgeLog.add(
                Link.app().getString(if (state == "failed") R.string.log_sms_failed else R.string.log_sms_sent, masked(number)),
            )
        }
        Link.notifyChanged()
        if (commandId.startsWith(OWN)) return
        val event = JSONObject().put("type", "sms").put("commandId", commandId)
        parts.error?.let { event.put("error", it) }
        Link.report(event.put("state", if (parts.error == null) kind else "failed"))
    }
}

class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val (kind, commandId) = intent.data?.pathSegments?.takeIf { it.size == 3 } ?: return
        if (kind == "sent") {
            Sms.result(kind, commandId, if (resultCode == Activity.RESULT_OK) null else reason(resultCode))
            return
        }
        val report = SmsMessage.createFromPdu(intent.getByteArrayExtra("pdu") ?: return, intent.getStringExtra("format"))
        val status = report?.status ?: return
        when {
            status < 0x20 -> Sms.result(kind, commandId, null)
            status >= 0x40 -> Sms.result(kind, commandId, "The network could not deliver it")
            // in between: the network is still trying
        }
    }

    private fun reason(code: Int) = when (code) {
        SmsManager.RESULT_ERROR_NO_SERVICE -> "The phone has no mobile network"
        SmsManager.RESULT_ERROR_RADIO_OFF -> "The phone is in flight mode"
        SmsManager.RESULT_ERROR_LIMIT_EXCEEDED -> "Android stopped this app from sending more SMS for now"
        else -> "The SIM or the network refused it (code $code)"
    }

    companion object {
        fun intent(context: Context, kind: String, commandId: String, part: Int): PendingIntent {
            val intent = Intent(context, SmsReceiver::class.java).setData(Uri.parse("sim-sms://result/$kind/$commandId/$part"))
            // Android adds the delivery report to the intent itself, so that one may be changed. It only reaches this app.
            val mutable = if (kind == "delivered" && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE
            else if (kind == "delivered") 0 else PendingIntent.FLAG_IMMUTABLE
            return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or mutable)
        }
    }
}
