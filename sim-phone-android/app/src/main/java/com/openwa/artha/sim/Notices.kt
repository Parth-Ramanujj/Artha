package com.openwa.artha.sim

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri

/** The two notifications: whether the phone is connected, and the call going on. */
object Notices {
    const val LINK_ID = 1
    private const val CALL_ID = 2
    private const val LINK_CHANNEL = "link"
    private const val CALL_CHANNEL = "calls"

    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

    fun createChannels(context: Context) {
        val link = NotificationChannel(LINK_CHANNEL, context.getString(R.string.channel_link), NotificationManager.IMPORTANCE_LOW)
        // Quiet: Android itself rings, and the call screen opens by itself. This is the way back to that screen.
        val calls = NotificationChannel(CALL_CHANNEL, context.getString(R.string.channel_calls), NotificationManager.IMPORTANCE_LOW)
        manager(context).createNotificationChannels(listOf(link, calls))
    }

    private fun open(context: Context, intent: Intent) =
        PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)

    fun link(context: Context): Notification {
        val server = Uri.parse(Link.store.server.orEmpty()).host.orEmpty()
        return Notification.Builder(context, LINK_CHANNEL)
            .setSmallIcon(R.drawable.ic_call)
            .setContentTitle(context.getString(if (Link.isOnline) R.string.online else R.string.connecting, server))
            .setContentIntent(open(context, Intent(context, MainActivity::class.java)))
            .setOngoing(true)
            .build()
    }

    fun updateLink(context: Context) = manager(context).notify(LINK_ID, link(context))

    fun showCall(context: Context) {
        val current = Calls.shown.lastOrNull() ?: return hideCall(context)
        val notice = Notification.Builder(context, CALL_CHANNEL)
            .setSmallIcon(R.drawable.ic_call)
            .setContentTitle(InCallActivity.nameOf(context, current))
            .setContentText(context.getString(InCallActivity.stateText(current)))
            .setCategory(Notification.CATEGORY_CALL)
            .setContentIntent(open(context, InCallActivity.intent(context)))
            .setOngoing(true)
            .build()
        manager(context).notify(CALL_ID, notice)
    }

    fun hideCall(context: Context) = manager(context).cancel(CALL_ID)
}
