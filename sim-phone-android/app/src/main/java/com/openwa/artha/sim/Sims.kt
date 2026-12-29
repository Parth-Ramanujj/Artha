package com.openwa.artha.sim

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.telephony.SubscriptionInfo
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager

data class Sim(val slot: Int, val label: String, val subscriptionId: Int)

/** The SIM cards in the phone. */
@SuppressLint("MissingPermission") // every function checks Access.canReadSims first
object Sims {
    private fun infos(context: Context): List<SubscriptionInfo> {
        if (!Access.canReadSims(context)) return emptyList()
        return context.getSystemService(SubscriptionManager::class.java).activeSubscriptionInfoList.orEmpty()
    }

    fun list(context: Context): List<Sim> = infos(context)
        .filter { it.simSlotIndex in 0..3 }
        .map { Sim(it.simSlotIndex, it.displayName?.toString()?.take(40) ?: "SIM ${it.simSlotIndex + 1}", it.subscriptionId) }
        .sortedBy { it.slot }

    /** The accounts Android can call with, one for each SIM. */
    fun accounts(context: Context): List<PhoneAccountHandle> =
        if (Access.canReadSims(context)) telecom(context).callCapablePhoneAccounts else emptyList()

    fun account(context: Context, slot: Int): PhoneAccountHandle? {
        val info = infos(context).find { it.simSlotIndex == slot } ?: return null
        return accounts(context).find { subscriptionOf(context, it, info) }
    }

    fun slotOf(context: Context, account: PhoneAccountHandle?): Int? =
        account?.let { infos(context).find { info -> subscriptionOf(context, it, info) }?.simSlotIndex }

    /** The SIM Android uses when nobody chose one: the phone's own setting, else the first. */
    fun defaultAccount(context: Context): PhoneAccountHandle? =
        if (!Access.canReadSims(context)) null
        else telecom(context).getDefaultOutgoingPhoneAccount(PhoneAccount.SCHEME_TEL) ?: accounts(context).firstOrNull()

    fun label(context: Context, account: PhoneAccountHandle): String =
        telecom(context).getPhoneAccount(account)?.label?.toString() ?: account.id

    @Suppress("DEPRECATION") // iccId: the only way on Android 10
    private fun subscriptionOf(context: Context, account: PhoneAccountHandle, info: SubscriptionInfo): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            context.getSystemService(TelephonyManager::class.java).getSubscriptionId(account) == info.subscriptionId
        } else {
            account.id == info.subscriptionId.toString() || account.id == info.iccId
        }

    private fun telecom(context: Context) = context.getSystemService(TelecomManager::class.java)
}
