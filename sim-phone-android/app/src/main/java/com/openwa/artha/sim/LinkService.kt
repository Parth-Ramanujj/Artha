package com.openwa.artha.sim

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.util.Log

/** Keeps the app alive, with a notification, so the dashboard can reach this phone while its screen is off. */
class LinkService : Service() {
    private val refresh = { Notices.updateLink(this) }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        Link.watchers.add(refresh)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // First of all, and every time: Android closes an app that was started this way and does not show it.
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(Notices.LINK_ID, Notices.link(this), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(Notices.LINK_ID, Notices.link(this))
        }
        if (!Link.store.isPaired) {
            stopSelf()
            return START_NOT_STICKY
        }
        Link.connect()
        WakeReceiver.schedule(this)
        return START_STICKY
    }

    override fun onDestroy() {
        Link.watchers.remove(refresh)
        super.onDestroy()
    }

    companion object {
        fun intent(context: Context) = Intent(context, LinkService::class.java)

        fun start(context: Context) {
            if (!Link.store.isPaired) return
            try {
                context.startForegroundService(intent(context))
            } catch (e: IllegalStateException) {
                // Android 12 and newer refuse this in the background until "Keep it running" is allowed.
                Log.w("ArthaLink", "Could not start in the background", e)
            }
        }
    }
}

/** Brings the connection back after a restart, an update, and every ten minutes while the phone sleeps. */
class WakeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!Link.store.isPaired) return
        LinkService.start(context)
        Link.reconnect()
    }

    companion object {
        private const val EVERY_MS = 10 * 60_000L

        fun schedule(context: Context) {
            val intent = Intent(context, WakeReceiver::class.java)
            val wake = PendingIntent.getBroadcast(context, 1, intent, PendingIntent.FLAG_IMMUTABLE)
            context.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(
                AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + EVERY_MS, wake,
            )
        }
    }
}
