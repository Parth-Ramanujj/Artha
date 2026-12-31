package com.openwa.artha.sim

import android.Manifest.permission.CALL_PHONE
import android.Manifest.permission.POST_NOTIFICATIONS
import android.Manifest.permission.READ_PHONE_STATE
import android.annotation.SuppressLint
import android.app.Activity
import android.app.role.RoleManager
import android.content.Intent
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import kotlin.concurrent.thread

/**
 * The app's one screen: a dark header with the connection, the chosen tab, and the tabs at the bottom.
 * Each tab is drawn by its own file (PhoneTab.kt and the others) into `page`.
 */
class MainActivity : Activity() {
    var tab = Tab.PHONE
        private set

    /** What the tabs typed and chose, kept here so drawing a tab again loses nothing. */
    val typed = Typed()

    private lateinit var page: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var pill: TextView
    private lateinit var nav: LinearLayout

    /** What the page shows now; it is drawn again only when this changes. */
    private var shown: String? = null
    private val refresh = { show() }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        frame()
        tab = state?.getString("tab")?.let { runCatching { Tab.valueOf(it) }.getOrNull() }
            ?: if (Link.store.isPaired) Tab.PHONE else Tab.LINK
        if (state == null) fillFrom(intent)
        show()
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putString("tab", tab.name)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        fillFrom(intent)
    }

    override fun onResume() {
        super.onResume()
        Link.watchers.add(refresh)
        Calls.watchers.add(refresh)
        LinkService.start(this)
        HelperStart.again()
        Link.sayHello() // a permission may have changed in the settings
        if (tab == Tab.CALLS) loadCalls()
        show()
    }

    override fun onPause() {
        Link.watchers.remove(refresh)
        Calls.watchers.remove(refresh)
        super.onPause()
    }

    /** A `tel:` number from the dial pad, a tab, or the QR code of the dashboard opened with another scanner. */
    private fun fillFrom(intent: Intent) {
        intent.getStringExtra(EXTRA_NUMBER)?.let { typed.dial = it }
        intent.getStringExtra(EXTRA_TAB)?.let { name -> Tab.entries.find { it.name == name }?.let(::go) }
        intent.dataString?.let(PairLink::parse)?.let { link ->
            typed.server = link.server
            typed.code = link.code
            typed.pairWithKey = false
            go(Tab.LINK)
        }
    }

    // ── the frame ──

    private fun frame() {
        val root = LinearLayout(this)
        root.orientation = LinearLayout.VERTICAL
        root.setBackgroundColor(Look.PAGE)

        val header = LinearLayout(this)
        header.gravity = Gravity.CENTER_VERTICAL
        header.setBackgroundColor(Look.NAVY)
        header.setPadding(dp(16), dp(12), dp(16), dp(12))
        val icon = ImageView(this)
        icon.setImageResource(R.drawable.ic_launcher)
        icon.background = rounded(Look.GREEN, 12)
        header.addView(icon, LinearLayout.LayoutParams(dp(42), dp(42)))
        val names = LinearLayout(this)
        names.orientation = LinearLayout.VERTICAL
        names.setPadding(dp(12), 0, dp(8), 0)
        names.title(getString(R.string.app_name), 20f, Look.WHITE)
        names.note(getString(R.string.subtitle), 13f, Look.SUBTITLE)
        header.addView(names, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        pill = TextView(this)
        pill.textSize = 13f
        pill.setTypeface(pill.typeface, Typeface.BOLD)
        pill.setPadding(dp(12), dp(6), dp(12), dp(6))
        header.addView(pill)
        root.addView(header)

        page = LinearLayout(this)
        page.orientation = LinearLayout.VERTICAL
        page.setPadding(dp(16), dp(16), dp(16), dp(16))
        scroll = ScrollView(this)
        scroll.isFillViewport = true
        scroll.addView(page)
        root.addView(scroll, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))

        nav = LinearLayout(this)
        nav.setBackgroundColor(Look.WHITE)
        nav.setPadding(dp(4), dp(8), dp(4), dp(8))
        val line = View(this)
        line.setBackgroundColor(Look.LINE)
        root.addView(line, LinearLayout.LayoutParams(MATCH_PARENT, dp(1)))
        root.addView(nav)

        // The header goes behind the status bar, the tabs above the navigation bar, and the page shrinks for the keyboard.
        root.setOnApplyWindowInsetsListener { _, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                val keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom
                header.setPadding(dp(16) + bars.left, dp(12) + bars.top, dp(16) + bars.right, dp(12))
                nav.setPadding(dp(4) + bars.left, dp(8), dp(4) + bars.right, dp(8) + bars.bottom)
                nav.visibility = if (keyboard > 0) View.GONE else View.VISIBLE
                root.setPadding(0, 0, 0, if (keyboard > 0) keyboard else 0)
            }
            insets
        }
        setContentView(root)
    }

    private fun drawHeader() {
        val (label, color) = when {
            !Link.store.isPaired -> getString(R.string.pill_not_paired) to Look.AMBER
            Link.isOnline -> getString(R.string.pill_online) to Look.GREEN
            else -> getString(R.string.pill_offline) to Look.MUTED
        }
        pill.text = "● $label"
        pill.setTextColor(Look.WHITE)
        pill.background = rounded(color, 16)
        pill.contentDescription = label
    }

    private fun visibleTabs() = Tab.entries.filter {
        (it != Tab.AI || !Link.store.isPaired || Link.store.aiAllowed) && (it != Tab.CUSTOMERS || Link.store.isPaired)
    }

    private fun drawNav() {
        nav.removeAllViews()
        for (each in visibleTabs()) {
            val chosen = each == tab
            val item = LinearLayout(this)
            item.orientation = LinearLayout.VERTICAL
            item.gravity = Gravity.CENTER_HORIZONTAL
            item.isClickable = true
            item.background = pressable(0x00000000, 16)
            item.contentDescription = getString(each.label)
            item.isSelected = chosen
            if (Build.VERSION.SDK_INT >= 30) item.stateDescription = getString(if (chosen) R.string.chosen else R.string.not_chosen)
            item.setOnClickListener { go(each) }
            val holder = FrameLayout(this)
            holder.setPadding(dp(18), dp(4), dp(18), dp(4))
            if (chosen) holder.background = rounded(Look.PILL, 16)
            val icon = ImageView(this)
            icon.setImageResource(each.icon)
            icon.imageTintList = android.content.res.ColorStateList.valueOf(if (chosen) Look.GREEN else Look.MUTED)
            holder.addView(icon, FrameLayout.LayoutParams(dp(24), dp(24)))
            item.addView(holder)
            val label = TextView(this)
            label.text = getString(each.label)
            label.textSize = 12.5f
            label.setPadding(0, dp(4), 0, 0)
            label.setTextColor(if (chosen) Look.GREEN else Look.MUTED)
            if (chosen) label.setTypeface(label.typeface, Typeface.BOLD)
            item.addView(label)
            nav.addView(item, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        }
    }

    fun go(to: Tab) {
        if (to == tab && shown != null) return
        tab = to
        shown = null
        if (typed.aiOpen != null) openAiCall(null, redraw = false)
        if (typed.listOpen != null) openList(null, redraw = false)
        if (to == Tab.CALLS) loadCalls()
        if (to == Tab.AI) Link.askAiCalls()
        if (to == Tab.CUSTOMERS) Link.askLists()
        show()
        scroll.scrollTo(0, 0)
    }

    private var backCallback: Any? = null

    /** Opens the page of one AI call, or with null goes back to the list. Back closes the page. */
    fun openAiCall(id: String?, redraw: Boolean = true) {
        typed.aiOpen = id
        if (id != null) Link.askAiCallDetail(id)
        redrawPage(redraw)
    }

    /** Opens a call list (or with null the lists), and in it a person (or with null the list). */
    fun openList(listId: String?, personId: String? = null, redraw: Boolean = true) {
        if (listId != typed.listOpen) {
            typed.listPageNo = 1
            typed.listFilter = null
            typed.listResult = null
            if (listId != null) Link.askListPage(listId, null, 1)
        }
        if (personId != typed.personOpen) typed.personNotes = null
        typed.listOpen = listId
        typed.personOpen = personId
        if (listId == null) Link.askLists()
        redrawPage(redraw)
    }

    private fun redrawPage(redraw: Boolean) {
        if (Build.VERSION.SDK_INT >= 33) {
            val back = backCallback as? OnBackInvokedCallback ?: OnBackInvokedCallback { goBack() }.also { backCallback = it }
            onBackInvokedDispatcher.unregisterOnBackInvokedCallback(back)
            if (canGoBack()) onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, back)
        }
        if (!redraw) return
        show()
        scroll.scrollTo(0, 0)
    }

    private fun canGoBack() = typed.aiOpen != null || typed.listOpen != null

    /** One page back inside a tab: a person to their list, a list to the lists, an AI call to the AI calls. */
    private fun goBack() = when {
        typed.personOpen != null -> openList(typed.listOpen, null)
        typed.listOpen != null -> openList(null)
        typed.aiOpen != null -> openAiCall(null)
        else -> Unit
    }

    // Android 10-12 only: from 13 on, the callback registered in redrawPage handles back.
    @SuppressLint("GestureBackNavigation")
    @Deprecated("Android 13+ uses the callback in redrawPage")
    override fun onBackPressed() {
        if (canGoBack()) goBack() else @Suppress("DEPRECATION") super.onBackPressed()
    }

    /** Picks an .xlsx or .csv on the phone, for a new call list. */
    fun pickListFile() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, LIST_TYPES)
        runCatching { startActivityForResult(intent, PICK_LIST) }.onFailure { toast(getString(R.string.list_no_picker)) }
    }

    @Deprecated("Activity results without AndroidX")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data)
        val uri = data?.data
        if (requestCode != PICK_LIST || resultCode != RESULT_OK || uri == null) return
        typed.uploading = true
        show(force = true)
        thread {
            val file = ListFile.read(this, uri)
            runOnUiThread {
                if (file == null) {
                    typed.uploading = false
                    show(force = true)
                    return@runOnUiThread toast(getString(R.string.list_too_big))
                }
                Link.uploadList(file.bytes, file.name, file.mime, typed.uploadName.ifBlank { ListFile.listName(file.name) }) { error, added ->
                    typed.uploading = false
                    typed.uploadName = ""
                    toast(error ?: getString(R.string.list_uploaded, added))
                    if (error == null) Link.askLists()
                    show(force = true)
                }
            }
        }
    }

    /** Draws the page again when what it shows has changed. */
    fun show(force: Boolean = false) {
        if (tab !in visibleTabs()) tab = Tab.PHONE
        drawHeader()
        drawNav()
        val state = "$tab " + when (tab) {
            Tab.PHONE -> phoneState()
            Tab.CALLS -> callsState()
            Tab.CUSTOMERS -> customersState()
            Tab.SMS -> smsState()
            Tab.AI -> aiState()
            Tab.LINK -> linkState()
        }
        if (!force && state == shown) return
        shown = state
        page.removeAllViews()
        when (tab) {
            Tab.PHONE -> page.phoneTab(this)
            Tab.CALLS -> page.callsTab(this)
            Tab.CUSTOMERS -> page.customersTab(this)
            Tab.SMS -> page.smsTab(this)
            Tab.AI -> page.aiTab(this)
            Tab.LINK -> page.linkTab(this)
        }
    }

    // ── what several tabs need ──

    /** The SIMs to choose from; empty when there is only one. */
    fun simChoices(): List<Sim> = Sims.list(this).takeIf { it.size > 1 }.orEmpty()

    /** "SIM 1 · Jio"; just "SIM 1" when the SIM has no name of its own. */
    fun simLabel(sim: Sim): String {
        val number = getString(R.string.sim_n, sim.slot + 1)
        val own = sim.label.takeIf { it.isNotBlank() && !it.equals(number, ignoreCase = true) && !it.equals("SIM${sim.slot + 1}", true) }
        return if (own == null) number else "$number · $own"
    }

    /** Places a call on the chosen SIM, with the same checks as before. */
    fun call(number: String, slot: Int? = Link.store.chosenSim.takeIf { it >= 0 }) {
        val typedNumber = number.trim()
        if (typedNumber.isEmpty()) return
        if (!Access.canControlCalls(this)) return toast(getString(R.string.allow_first))
        val account = slot?.let { Sims.account(this, it) }
        // A second call goes out on the SIM that is already talking: only calls on one SIM can be joined.
        Calls.place(typedNumber, Calls.live.firstOrNull()?.call?.details?.accountHandle ?: account)
    }

    fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()

    // ── permissions ──

    class Step(val title: Int, val why: Int, val done: Boolean, val ask: () -> Unit)

    fun steps(): List<Step> = listOfNotNull(
        Step(R.string.step_dialer, R.string.step_dialer_why, Access.canControlCalls(this), ::askPhoneApp),
        Step(R.string.step_sms, R.string.step_sms_why, Access.canSendSms(this)) {
            ask(android.Manifest.permission.SEND_SMS, READ_PHONE_STATE)
        },
        if (Build.VERSION.SDK_INT < 33) null
        else Step(R.string.step_notifications, R.string.step_notifications_why, Access.has(this, POST_NOTIFICATIONS)) {
            ask(POST_NOTIFICATIONS)
        },
        Step(R.string.step_battery, R.string.step_battery_why, ignoresBattery(), ::askBattery),
    )

    fun askPhoneApp() {
        if (Access.isPhoneApp(this)) return ask(CALL_PHONE, READ_PHONE_STATE)
        val roles = getSystemService(RoleManager::class.java)
        startActivityForResult(roles.createRequestRoleIntent(RoleManager.ROLE_DIALER), 1)
    }

    fun ask(vararg permissions: String) {
        val missing = permissions.filter { !Access.has(this, it) }
        // Refused twice before: Android no longer asks, only its settings page can allow it.
        if (missing.any { it in refused && !shouldShowRequestPermissionRationale(it) }) return openSettings()
        requestPermissions(missing.toTypedArray(), 2)
    }

    private val refused = mutableSetOf<String>()

    override fun onRequestPermissionsResult(code: Int, permissions: Array<String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        refused += permissions.filter { !Access.has(this, it) }
        if (tab == Tab.CALLS) loadCalls()
        Link.sayHello()
        Link.syncHistorySoon(1_000)
        show()
    }

    private fun ignoresBattery() = getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)

    @SuppressLint("BatteryLife") // the whole use of this app is to be reachable while the phone sleeps
    private fun askBattery() =
        startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))

    fun openSettings() =
        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))

    companion object {
        const val EXTRA_TAB = "tab"
        const val EXTRA_NUMBER = "number"
        private const val PICK_LIST = 7
        private val LIST_TYPES = arrayOf(
            "text/csv",
            "text/comma-separated-values",
            "text/plain",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/vnd.ms-excel",
            "application/octet-stream",
        )
    }
}

/** Everything typed or chosen on the tabs. */
class Typed {
    var dial = ""
    var callsFilter = 0
    var calls: List<CallHistory.Row>? = null
    var smsNumber = ""
    var smsText = ""
    var smsFilter = 0
    var aiAgent: String? = null
    var aiNumber = ""
    var aiName = ""
    var aiGreeting = ""
    var aiBriefing = ""
    var aiBusy = false
    var aiResult: String? = null
    var aiFailed = false
    /** 0: the list of AI calls, 1: a new AI call. */
    var aiView = 0
    /** The AI call whose page is open. */
    var aiOpen: String? = null
    var listOpen: String? = null
    var personOpen: String? = null
    var listFilter: String? = null
    var listPageNo = 1
    var listAgent: String? = null
    var listOnlyNew = true
    var listConsent = false
    var listBusy = false
    var listResult: String? = null
    /** What is typed in a person's note box; null until it is touched. */
    var personNotes: String? = null
    var uploadName = ""
    var uploading = false
    var pairWithKey = true
    var server = ""
    var code = ""
    var apiKey = ""
    var phoneName = Build.MODEL.orEmpty()
    var pairing = false
    var guideOpen = false
}
