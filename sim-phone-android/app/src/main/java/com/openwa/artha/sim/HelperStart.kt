package com.openwa.artha.sim

import android.Manifest.permission.WRITE_SECURE_SETTINGS
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities.TRANSPORT_WIFI
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import java.io.IOException
import java.net.ConnectException
import java.net.NetworkInterface
import java.security.GeneralSecurityException
import java.security.KeyPair
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLException

/**
 * Starts the call sound helper (CallSound) without a cable or a computer: switches Android's wireless debugging on for
 * a moment and asks it on the phone itself. Does nothing until setup-no-cable.cmd was run once for this phone, and
 * nothing while USB debugging is off.
 */
object HelperStart {
    private const val TAG = "ArthaHelper"
    private const val USB_DEBUGGING = Settings.Global.ADB_ENABLED
    private const val WIRELESS_DEBUGGING = "adb_wifi_enabled"
    private const val SETUP_PORT = 5555 // open only while setup-no-cable.cmd runs
    private const val FIND_MS = 60_000L // the first time on a Wi-Fi, someone has to allow it
    private const val AGAIN_MS = 120_000L
    private const val TRIES = 3 // each may show Android's question about an unknown Wi-Fi

    private val busy = AtomicBoolean()

    @Volatile private var triesLeft = TRIES
    @Volatile private var notBefore = 0L
    @Volatile private var wasReady = false
    @Volatile private var shizukuNotBefore = 0L

    /** One of the ways is ready: the computer setup (or a pairing on the phone), or Shizuku. */
    fun isSetUp(context: Context) = bySettings(context) || Shizu.ready()

    private fun bySettings(context: Context) = Build.VERSION.SDK_INT >= 30 && Access.has(context, WRITE_SECURE_SETTINGS)

    /** Another network, or someone opened the app: worth trying afresh. */
    fun again() {
        triesLeft = TRIES
        notBefore = 0
        shizukuNotBefore = 0
    }

    /** Called every 20 seconds, not on the main thread: starts the helper when it does not run. */
    fun keep(context: Context, ready: Boolean) {
        if (wasReady && !ready) again()
        wasReady = ready
        if (!ready && Shizu.ready()) return byShizuku(context)
        if (ready || !bySettings(context) || !isOn(context, USB_DEBUGGING) || !busy.compareAndSet(false, true)) return
        val saved = context.getSharedPreferences("helper", Context.MODE_PRIVATE)
        fun allowed(yes: Boolean) = saved.edit().putBoolean("allowed", yes).apply()
        try {
            val key = saved.getString("key", null)?.let(Adb::load)
                ?: Adb.newKey().also { saved.edit().putString("key", Adb.save(it)).apply() }
            val printed = (if (saved.getBoolean("allowed", false)) null else atSetup(context, key, ::allowed))
                ?: overWifi(context, key) ?: return
            Log.i(TAG, "Started: ${printed.trim().takeLast(200)}")
            if ("NOT POSSIBLE" in printed) triesLeft = 0
        } catch (e: IOException) {
            if (e is SSLException) allowed(false) // the key may be forgotten: let the setup be run again
            Log.w(TAG, "Start failed", e)
        } catch (e: GeneralSecurityException) {
            Log.w(TAG, "Start failed", e)
        } finally {
            busy.set(false)
        }
    }

    /** Shizuku runs the same command; once in 2 minutes at most, so a helper that is starting is not started twice. */
    private fun byShizuku(context: Context) {
        if (SystemClock.elapsedRealtime() < shizukuNotBefore || !busy.compareAndSet(false, true)) return
        try {
            shizukuNotBefore = SystemClock.elapsedRealtime() + AGAIN_MS
            val printed = Shizu.run(context, start(context)) ?: return
            Log.i(TAG, "Started by Shizuku: ${printed.trim().takeLast(200)}")
        } finally {
            busy.set(false)
        }
    }

    /** The same as start-call-sound.cmd. The path is this app's own. */
    internal fun start(context: Context) = command(context.applicationInfo.sourceDir)

    internal fun command(apk: String) =
        "export CLASSPATH='$apk'; setsid nohup app_process / ${CallSound::class.java.name} " +
            "> /data/local/tmp/artha-call-sound.log 2>&1 < /dev/null & sleep 3; cat /data/local/tmp/artha-call-sound.log"

    /** Null when the setup does not run now. The key is let in before the command is done, and the port closed soon after. */
    private fun atSetup(context: Context, key: KeyPair, allowed: (Boolean) -> Unit): String? = try {
        Adb.run(SETUP_PORT, key, start(context)) { allowed(true) }
    } catch (_: ConnectException) {
        null
    }

    /** Null when it is not the moment to try. */
    private fun overWifi(context: Context, key: KeyPair): String? {
        val networks = context.getSystemService(ConnectivityManager::class.java)
        val onWifi = networks.getNetworkCapabilities(networks.activeNetwork)?.hasTransport(TRANSPORT_WIFI) == true
        val isOn = isOn(context, WIRELESS_DEBUGGING) // someone answered Android's question later than we waited
        if (!onWifi || !isOn && (triesLeft <= 0 || SystemClock.elapsedRealtime() < notBefore)) return null
        if (!isOn) triesLeft--
        notBefore = SystemClock.elapsedRealtime() + AGAIN_MS
        set(context, WIRELESS_DEBUGGING, 1)
        try {
            return onOwnPort(context) { port -> Adb.run(port, key, start(context)) }
        } finally {
            set(context, WIRELESS_DEBUGGING, 0) // always: it lets computers on the Wi-Fi try to get in
        }
    }

    /** Android takes another port each time and announces it on the network. */
    private fun onOwnPort(context: Context, work: (Int) -> String): String {
        val nsd = context.getSystemService(NsdManager::class.java)
        val ports = LinkedBlockingQueue<Int>()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onServiceFound(service: NsdServiceInfo) {
                @Suppress("DEPRECATION") // its successor needs Android 14
                nsd.resolveService(service, object : NsdManager.ResolveListener {
                    override fun onServiceResolved(info: NsdServiceInfo) {
                        // Other phones on this Wi-Fi may have it on as well.
                        if (info.host?.let(NetworkInterface::getByInetAddress) != null) ports.offer(info.port)
                    }

                    override fun onResolveFailed(info: NsdServiceInfo, error: Int) = Unit
                })
            }

            override fun onServiceLost(service: NsdServiceInfo) = Unit
            override fun onDiscoveryStarted(type: String) = Unit
            override fun onDiscoveryStopped(type: String) = Unit
            override fun onStartDiscoveryFailed(type: String, error: Int) = Unit
            override fun onStopDiscoveryFailed(type: String, error: Int) = Unit
        }
        nsd.discoverServices("_adb-tls-connect._tcp", NsdManager.PROTOCOL_DNS_SD, listener)
        try {
            val end = SystemClock.elapsedRealtime() + FIND_MS
            while (true) {
                val port = ports.poll(end - SystemClock.elapsedRealtime(), TimeUnit.MILLISECONDS)
                    ?: throw IOException("Wireless debugging did not start: no Wi-Fi, or not allowed on this one")
                Log.i(TAG, "Wireless debugging is on port $port")
                try {
                    return work(port)
                } catch (_: ConnectException) {
                    // the port of an earlier time, still announced
                }
            }
        } finally {
            runCatching { nsd.stopServiceDiscovery(listener) }
        }
    }

    private fun isOn(context: Context, setting: String) = Settings.Global.getInt(context.contentResolver, setting, 0) == 1

    private fun set(context: Context, setting: String, value: Int) =
        Settings.Global.putInt(context.contentResolver, setting, value)
}
