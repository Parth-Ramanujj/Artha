package com.openwa.artha.sim

import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout

fun MainActivity.phoneState() = "${Access.canControlCalls(this)} ${simChoices().size} ${Link.store.chosenSim} ${Link.store.aiAllowed}"

/** A dial pad with a SIM choice, "Call" and "AI call". */
fun LinearLayout.phoneTab(screen: MainActivity) {
    val typed = screen.typed
    if (!Access.canControlCalls(screen)) {
        card(Look.AMBER_BG, Look.AMBER_LINE) {
            title(screen.getString(R.string.make_phone_app), 18f, Look.AMBER_TEXT)
            note(screen.getString(R.string.make_phone_app_why), 14f, Look.AMBER_TEXT)
            gap(10)
            action(screen.getString(R.string.allow), Kind.DARK) { screen.askPhoneApp() }
        }
    }

    // The number, with a key to delete inside the box: a press deletes one digit, a long press all.
    val box = LinearLayout(context)
    box.gravity = Gravity.CENTER_VERTICAL
    box.background = context.rounded(Look.WHITE, 22, Look.LINE)
    box.setPadding(context.dp(18), context.dp(6), context.dp(10), context.dp(6))
    val number = EditText(context)
    number.hint = screen.getString(R.string.enter_number)
    number.contentDescription = screen.getString(R.string.enter_number)
    number.inputType = InputType.TYPE_CLASS_PHONE
    number.textSize = 30f
    number.setTextColor(Look.TEXT)
    number.background = null
    number.setText(typed.dial)
    number.setSelection(typed.dial.length)
    number.addTextChangedListener(object : android.text.TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
        override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
        override fun afterTextChanged(s: android.text.Editable?) {
            typed.dial = s?.toString().orEmpty()
        }
    })
    box.addView(number, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
    val delete = ImageView(context)
    delete.setImageResource(R.drawable.ic_backspace)
    delete.imageTintList = android.content.res.ColorStateList.valueOf(Look.NAVY)
    delete.contentDescription = screen.getString(R.string.delete)
    delete.setPadding(context.dp(12), context.dp(12), context.dp(12), context.dp(12))
    delete.background = context.pressable(0x00000000, 24)
    delete.setOnClickListener { number.text.apply { if (isNotEmpty()) delete(length - 1, length) } }
    delete.setOnLongClickListener { number.text.clear(); true }
    box.addView(delete, LinearLayout.LayoutParams(context.dp(56), context.dp(56)))
    addView(box, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, WRAP_CONTENT).apply { bottomMargin = context.dp(14) })

    val sims = screen.simChoices()
    if (sims.isNotEmpty()) {
        chips(sims.map(screen::simLabel), sims.indexOfFirst { it.slot == Link.store.chosenSim }) {
            Link.store.chosenSim = sims[it].slot
            screen.show()
        }
    }

    roundKeypad { number.append(it.toString()) }
    gap(4)
    row {
        action(screen.getString(R.string.call), Kind.PRIMARY, 1.4f) { screen.call(typed.dial) }
        if (!Link.store.isPaired || Link.store.aiAllowed) {
            action(screen.getString(R.string.ai_call), Kind.DARK, 1f) {
                typed.aiNumber = typed.dial
                screen.go(Tab.AI)
            }
        }
    }
}
