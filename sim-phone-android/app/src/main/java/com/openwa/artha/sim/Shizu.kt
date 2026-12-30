package com.openwa.artha.sim

import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import rikka.shizuku.Shizuku

/**
 * Shizuku, a free app that runs as Android's debugging user through Wireless debugging, without a computer. One of the
 * ways to start the call sound helper (plan 026); HelperStart uses it when the person allowed it.
 */
object Shizu {
    private const val TAG = "ArthaShizuku"
    private const val PACKAGE = "moe.shizuku.privileged.api"
    private const val REQUEST = 47

    fun installed(context: Context): Boolean = try {
        context.packageManager.getPackageInfo(PACKAGE, 0)
        true
    } catch (_: PackageManager.NameNotFoundException) {
        false
    }

    /** Shizuku runs, and Artha SIM may use it. */
    fun ready(): Boolean = try {
        Shizuku.pingBinder() && !Shizuku.isPreV11() && Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
    } catch (_: Throwable) {
        false
    }

    /** Shows Shizuku's own question; the answer comes on the main thread. False when Shizuku is not running. */
    fun ask(onResult: (Boolean) -> Unit) {
        val main = Handler(Looper.getMainLooper())
        try {
            if (!Shizuku.pingBinder()) return onResult(false)
            if (ready()) return onResult(true)
            Shizuku.addRequestPermissionResultListener(object : Shizuku.OnRequestPermissionResultListener {
                override fun onRequestPermissionResult(requestCode: Int, grantResult: Int) {
                    if (requestCode != REQUEST) return
                    Shizuku.removeRequestPermissionResultListener(this)
                    main.post { onResult(grantResult == PackageManager.PERMISSION_GRANTED) }
                }
            })
            Shizuku.requestPermission(REQUEST)
        } catch (e: Throwable) {
            Log.w(TAG, "Could not ask Shizuku", e)
            onResult(false)
        }
    }

    /** Runs one command as the debugging user. Null when it could not. Never on the main thread. */
    fun run(context: Context, command: String): String? {
        val bound = LinkedBlockingQueue<IShell>(1)
        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
                if (binder != null && binder.pingBinder()) bound.offer(IShell.Stub.asInterface(binder))
            }

            override fun onServiceDisconnected(name: ComponentName?) = Unit
        }
        val args = Shizuku.UserServiceArgs(ComponentName(context.packageName, ShellService::class.java.name))
            .daemon(false)
            .processNameSuffix("shell")
            .debuggable(BuildConfig.DEBUG)
            .version(BuildConfig.VERSION_CODE)
        return try {
            Shizuku.bindUserService(args, connection)
            bound.poll(10, TimeUnit.SECONDS)?.run(command)
        } catch (e: Throwable) {
            Log.w(TAG, "Shizuku could not run the command", e)
            null
        } finally {
            runCatching { Shizuku.unbindUserService(args, connection, true) }
        }
    }
}
