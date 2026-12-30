package com.openwa.artha.sim

import android.app.Application

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        Notices.createChannels(this)
        Link.init(this)
        Calls.init(this)
    }
}
