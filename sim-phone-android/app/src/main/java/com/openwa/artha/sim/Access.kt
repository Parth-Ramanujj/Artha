package com.openwa.artha.sim

import android.Manifest.permission.CALL_PHONE
import android.Manifest.permission.READ_PHONE_STATE
import android.Manifest.permission.SEND_SMS
import android.app.role.RoleManager
import android.content.Context
import android.content.pm.PackageManager.PERMISSION_GRANTED

/** What the person has allowed so far. */
object Access {
    fun has(context: Context, permission: String) = context.checkSelfPermission(permission) == PERMISSION_GRANTED

    fun isPhoneApp(context: Context) =
        context.getSystemService(RoleManager::class.java).isRoleHeld(RoleManager.ROLE_DIALER)

    fun canControlCalls(context: Context) = isPhoneApp(context) && has(context, CALL_PHONE)

    fun canSendSms(context: Context) = has(context, SEND_SMS)

    fun canReadSims(context: Context) = has(context, READ_PHONE_STATE)
}
