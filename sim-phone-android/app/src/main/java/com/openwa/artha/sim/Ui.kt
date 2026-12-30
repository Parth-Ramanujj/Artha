package com.openwa.artha.sim

import android.app.Activity
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.widget.Button
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** The few building blocks the three small screens share. */

fun Context.dp(value: Int) = (value * resources.displayMetrics.density).toInt()

/** A scrolling column that stays clear of the system bars and the keyboard. */
fun Activity.screen(build: LinearLayout.() -> Unit) {
    val column = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(20), dp(20), dp(20), dp(20))
        build()
    }
    val scroll = ScrollView(this).apply {
        isFillViewport = true
        addView(column)
        setOnApplyWindowInsetsListener { view, insets ->
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout())
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            }
            insets
        }
    }
    setContentView(scroll)
}

fun LinearLayout.gap(value: Int = 12) = addView(View(context), LinearLayout.LayoutParams(1, context.dp(value)))

fun LinearLayout.text(value: CharSequence, size: Float = 15f, center: Boolean = false): TextView {
    val view = TextView(context)
    view.text = value
    view.textSize = size
    if (center) view.gravity = Gravity.CENTER_HORIZONTAL
    addView(view, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    return view
}

fun LinearLayout.field(label: Int, type: Int, value: String = ""): EditText {
    val view = EditText(context)
    view.id = View.generateViewId()
    text(context.getString(label), 13f).labelFor = view.id
    view.inputType = type
    view.setText(value)
    addView(view, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    return view
}

fun LinearLayout.button(label: CharSequence, onClick: (View) -> Unit): Button {
    val view = Button(context)
    view.text = label
    view.isAllCaps = false
    view.setOnClickListener(onClick)
    val inRow = orientation == LinearLayout.HORIZONTAL
    addView(view, LinearLayout.LayoutParams(if (inRow) 0 else MATCH_PARENT, WRAP_CONTENT, if (inRow) 1f else 0f))
    return view
}

fun Button.red() = paint(0xFFDC2626.toInt())
fun Button.green() = paint(0xFF15803D.toInt())

private fun Button.paint(color: Int) {
    background.mutate().setTint(color)
    setTextColor(0xFFFFFFFF.toInt())
    textSize = 18f
}

fun LinearLayout.row(build: LinearLayout.() -> Unit) {
    val view = LinearLayout(context)
    view.build()
    addView(view, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
}

fun LinearLayout.keypad(onKey: (Char) -> Unit) = listOf("123", "456", "789", "*0#").forEach { keys ->
    row { keys.forEach { key -> button(key.toString()) { onKey(key) }.textSize = 22f } }
}

// ── the look of the main screen ──

object Look {
    const val NAVY = 0xFF0F172A.toInt()
    const val GREEN = 0xFF059669.toInt()
    const val PAGE = 0xFFF8FAFC.toInt()
    const val LINE = 0xFFE2E8F0.toInt()
    const val MUTED = 0xFF64748B.toInt()
    const val TEXT = 0xFF0F172A.toInt()
    const val WHITE = 0xFFFFFFFF.toInt()
    const val RED = 0xFFDC2626.toInt()
    const val AMBER = 0xFFD97706.toInt()
    const val AMBER_BG = 0xFFFEF9C3.toInt()
    const val AMBER_LINE = 0xFFFDE68A.toInt()
    const val AMBER_TEXT = 0xFF92400E.toInt()
    const val PILL = 0xFFD1FAE5.toInt()
    const val GREEN_SOFT = 0xFFD1FAE5.toInt()
    const val RED_SOFT = 0xFFFEE2E2.toInt()
    const val NAVY_SOFT = 0xFFE2E8F0.toInt()
    const val SUBTITLE = 0xFFCBD5E1.toInt()
}

fun Context.rounded(color: Int, radius: Int, stroke: Int? = null): GradientDrawable = GradientDrawable().apply {
    setColor(color)
    cornerRadius = dp(radius).toFloat()
    stroke?.let { setStroke(dp(1), it) }
}

/** The shape with the ripple Android shows when it is touched. */
fun Context.pressable(color: Int, radius: Int, stroke: Int? = null) =
    RippleDrawable(ColorStateList.valueOf(0x22000000), rounded(color, radius, stroke), null)

private fun LinearLayout.place(view: View, width: Int = MATCH_PARENT, height: Int = WRAP_CONTENT, below: Int = 0, weight: Float = 0f) {
    val params = LinearLayout.LayoutParams(width, height, weight)
    params.bottomMargin = context.dp(below)
    addView(view, params)
}

/** A white rounded box. */
fun LinearLayout.card(fill: Int = Look.WHITE, line: Int = Look.LINE, build: LinearLayout.() -> Unit): LinearLayout {
    val box = LinearLayout(context)
    box.orientation = LinearLayout.VERTICAL
    box.background = context.rounded(fill, 18, line)
    val pad = context.dp(16)
    box.setPadding(pad, pad, pad, pad)
    box.build()
    place(box, below = 14)
    return box
}

fun LinearLayout.title(value: CharSequence, size: Float = 20f, color: Int = Look.TEXT): TextView = text(value, size).apply {
    setTypeface(typeface, Typeface.BOLD)
    setTextColor(color)
}

fun LinearLayout.note(value: CharSequence, size: Float = 14f, color: Int = Look.MUTED): TextView =
    text(value, size).apply { setTextColor(color) }

/** A rounded input whose text is kept by `onChange`, so the screen can be drawn again without losing it. */
fun LinearLayout.input(
    hint: CharSequence,
    type: Int,
    value: String,
    lines: Int = 1,
    max: Int = 200,
    label: Boolean = false,
    onChange: (String) -> Unit,
): EditText {
    val view = EditText(context)
    view.id = View.generateViewId()
    // With `label` the name stays above the box, so a filled-in box still says what it is.
    if (label) note(hint, 13f, Look.TEXT).apply { labelFor = view.id; setPadding(context.dp(4), 0, 0, context.dp(6)) }
    view.hint = if (label) "" else hint
    view.contentDescription = hint
    view.inputType = type or if (lines > 1) InputType.TYPE_TEXT_FLAG_MULTI_LINE else 0
    view.filters = arrayOf(InputFilter.LengthFilter(max))
    view.typeface = Typeface.DEFAULT // a password field would otherwise show its hint in a typewriter font
    view.setText(value)
    view.textSize = 17f
    view.setTextColor(Look.TEXT)
    view.setHintTextColor(0xFF94A3B8.toInt())
    view.background = context.rounded(Look.WHITE, 16, 0xFFCBD5E1.toInt())
    val pad = context.dp(16)
    view.setPadding(pad, pad, pad, pad)
    if (lines > 1) {
        view.minLines = lines
        view.gravity = Gravity.TOP or Gravity.START
    }
    view.addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
        override fun afterTextChanged(s: Editable?) = onChange(s?.toString().orEmpty())
    })
    place(view, below = 12)
    return view
}

private fun Context.chip(label: String, chosen: Boolean, onClick: () -> Unit) = TextView(this).apply {
    text = label
    textSize = 15f
    gravity = Gravity.CENTER
    isAllCaps = false
    setTypeface(typeface, Typeface.BOLD)
    minHeight = dp(48)
    setPadding(dp(14), 0, dp(14), 0)
    setTextColor(if (chosen) Look.WHITE else Look.NAVY)
    background = pressable(if (chosen) Look.NAVY else Look.WHITE, 12, Look.NAVY)
    isSelected = chosen
    if (Build.VERSION.SDK_INT >= 30) stateDescription = context.getString(if (chosen) R.string.chosen else R.string.not_chosen)
    isClickable = true
    setOnClickListener { onClick() }
}

/** Choices side by side, one of them chosen. */
fun LinearLayout.chips(labels: List<String>, chosen: Int, onPick: (Int) -> Unit) {
    val row = LinearLayout(context)
    labels.forEachIndexed { i, label ->
        val params = LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f)
        if (i > 0) params.marginStart = context.dp(8)
        row.addView(context.chip(label, i == chosen) { onPick(i) }, params)
    }
    place(row, below = 12)
}

/** Choices in a row that scrolls sideways when they do not fit. */
fun LinearLayout.scrollChips(labels: List<String>, chosen: Int, onPick: (Int) -> Unit) {
    val row = LinearLayout(context)
    labels.forEachIndexed { i, label ->
        val params = LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT)
        if (i > 0) params.marginStart = context.dp(8)
        row.addView(context.chip(label, i == chosen) { onPick(i) }, params)
    }
    val scroll = HorizontalScrollView(context)
    scroll.isHorizontalScrollBarEnabled = false
    scroll.addView(row)
    place(scroll, below = 12)
}

enum class Kind { PRIMARY, DARK, FLAT }

/** A big rounded button. In a row it shares the width by `weight`. */
fun LinearLayout.action(label: CharSequence, kind: Kind = Kind.PRIMARY, weight: Float = 1f, onClick: (View) -> Unit): Button {
    val view = Button(context)
    view.text = label
    view.isAllCaps = false
    view.stateListAnimator = null
    view.textSize = if (kind == Kind.FLAT) 16f else 18f
    view.setTypeface(view.typeface, Typeface.BOLD)
    view.minHeight = context.dp(if (kind == Kind.FLAT) 48 else 56)
    view.setTextColor(if (kind == Kind.FLAT) Look.NAVY else Look.WHITE)
    view.background = when (kind) {
        Kind.PRIMARY -> context.pressable(Look.GREEN, 28)
        Kind.DARK -> context.pressable(Look.NAVY, 28)
        Kind.FLAT -> context.pressable(0x00000000, 12)
    }
    view.setOnClickListener(onClick)
    val inRow = orientation == LinearLayout.HORIZONTAL
    val params = LinearLayout.LayoutParams(if (inRow) 0 else MATCH_PARENT, WRAP_CONTENT, if (inRow) weight else 0f)
    if (inRow && childCount > 0) params.marginStart = context.dp(12)
    if (!inRow) params.bottomMargin = context.dp(8)
    addView(view, params)
    return view
}

/** A dial pad of round white keys, short enough that the Call buttons stay on the screen. */
fun LinearLayout.roundKeypad(onKey: (Char) -> Unit) = listOf("123", "456", "789", "*0#").forEach { keys ->
    val row = LinearLayout(context)
    keys.forEachIndexed { i, key ->
        val view = TextView(context)
        view.text = key.toString()
        view.textSize = 26f
        view.gravity = Gravity.CENTER
        view.setTextColor(Look.TEXT)
        view.setTypeface(view.typeface, Typeface.BOLD)
        view.background = context.pressable(Look.WHITE, 24, Look.LINE)
        view.isClickable = true
        view.setOnClickListener { onKey(key) }
        val params = LinearLayout.LayoutParams(0, context.dp(58), 1f)
        if (i > 0) params.marginStart = context.dp(10)
        row.addView(view, params)
    }
    place(row, below = 10)
}

/** A line with text on the left and a small button on the right. */
fun LinearLayout.heading(value: CharSequence, button: CharSequence? = null, onClick: () -> Unit = {}) {
    val row = LinearLayout(context)
    row.gravity = Gravity.CENTER_VERTICAL
    val label = TextView(context)
    label.text = value
    label.textSize = 22f
    label.setTextColor(Look.TEXT)
    label.setTypeface(label.typeface, Typeface.BOLD)
    row.addView(label, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
    if (button != null) row.action(button, Kind.FLAT, 0f) { onClick() }.layoutParams.width = WRAP_CONTENT
    place(row, below = 8)
}

/** A small dark button that sits at the end of a row. */
fun Context.smallButton(label: CharSequence, onClick: () -> Unit): Button = Button(this).apply {
    text = label
    isAllCaps = false
    stateListAnimator = null
    textSize = 15f
    setTypeface(typeface, Typeface.BOLD)
    setTextColor(Look.WHITE)
    background = pressable(Look.NAVY, 24)
    minWidth = 0
    minimumWidth = 0
    minHeight = dp(48)
    minimumHeight = dp(48)
    setPadding(dp(20), 0, dp(20), 0)
    setOnClickListener { onClick() }
}

/** Text on the left, a small button (or a tick when it is done) on the right. */
fun LinearLayout.askRow(title: CharSequence?, why: CharSequence?, button: CharSequence, done: Boolean = false, onClick: () -> Unit) {
    val row = LinearLayout(context)
    row.gravity = Gravity.CENTER_VERTICAL
    val words = LinearLayout(context)
    words.orientation = LinearLayout.VERTICAL
    if (title != null) words.title(title, 16f, if (done) Look.GREEN else Look.AMBER_TEXT)
    if (why != null && !done) words.note(why, 13.5f, Look.AMBER_TEXT)
    row.addView(words, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
    val end = if (done) {
        TextView(context).apply {
            text = "✓"
            textSize = 22f
            setTextColor(Look.GREEN)
            gravity = Gravity.CENTER
        }
    } else {
        context.smallButton(button, onClick)
    }
    row.addView(end, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = context.dp(12) })
    place(row)
}

/** A yellow box that asks for one thing, with its button on the same line. */
fun LinearLayout.banner(title: CharSequence?, why: CharSequence, button: CharSequence, onClick: () -> Unit) =
    card(Look.AMBER_BG, Look.AMBER_LINE) { askRow(title, why, button, onClick = onClick) }

/** A small round coloured dot. */
fun LinearLayout.dot(color: Int) {
    val view = View(context)
    view.background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(color) }
    addView(view, LinearLayout.LayoutParams(context.dp(10), context.dp(10)).apply { marginEnd = context.dp(10) })
}

/** A quiet centred line for an empty or loading list. */
fun LinearLayout.empty(value: CharSequence) = card {
    setPadding(context.dp(16), context.dp(28), context.dp(16), context.dp(28))
    note(value, 15f).gravity = Gravity.CENTER_HORIZONTAL
}
