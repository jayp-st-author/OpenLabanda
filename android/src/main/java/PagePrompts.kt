package studio.openlabanda.app

import android.app.AlertDialog
import android.widget.*
import org.mozilla.geckoview.*
import org.mozilla.geckoview.GeckoSession.PromptDelegate
import org.mozilla.geckoview.GeckoSession.PromptDelegate.*
import java.time.LocalDate
import java.time.format.DateTimeFormatter

class PagePrompts(private val host: Studio) : PromptDelegate {
    override fun onFilePrompt(session: GeckoSession, prompt: FilePrompt) = host.pick(session, prompt)

    private fun ask(session: GeckoSession, prompt: BasePrompt,
                    build: AlertDialog.Builder.((PromptResponse) -> Unit) -> Unit): GeckoResult<PromptResponse>? {
        val origin = host.visibleHost(session) ?: return null
        val result = GeckoResult<PromptResponse>()
        val dialog = AlertDialog.Builder(host).setTitle(origin)
            .setNegativeButton(android.R.string.cancel, null)
            .apply { build { result.complete(it) } }.create()
        dialog.setOnDismissListener { if (!prompt.isComplete) result.complete(prompt.dismiss()) }
        prompt.setDelegate(object : PromptInstanceDelegate {
            override fun onPromptDismiss(prompt: BasePrompt) = dialog.dismiss()
        })
        dialog.show()
        return result
    }

    override fun onAlertPrompt(session: GeckoSession, prompt: AlertPrompt) = ask(session, prompt) {
        setMessage(prompt.message).setNegativeButton(android.R.string.ok, null)
    }

    override fun onButtonPrompt(session: GeckoSession, prompt: ButtonPrompt) = ask(session, prompt) { done ->
        setMessage(prompt.message).setPositiveButton(android.R.string.ok) { _, _ -> done(prompt.confirm(ButtonPrompt.Type.POSITIVE)) }
            .setNegativeButton(android.R.string.cancel) { _, _ -> done(prompt.confirm(ButtonPrompt.Type.NEGATIVE)) }
    }

    override fun onBeforeUnloadPrompt(session: GeckoSession, prompt: BeforeUnloadPrompt) = ask(session, prompt) { done ->
        setMessage("Leave this page? Changes you have not saved may be lost.")
            .setPositiveButton("Leave") { _, _ -> done(prompt.confirm(AllowOrDeny.ALLOW)) }
            .setNegativeButton("Stay") { _, _ -> done(prompt.confirm(AllowOrDeny.DENY)) }
    }

    override fun onPopupPrompt(session: GeckoSession, prompt: PopupPrompt): GeckoResult<PromptResponse>? {
        val url = prompt.targetUri ?: return null
        if (host.resuming(session, url)) return GeckoResult.fromValue(prompt.confirm(AllowOrDeny.ALLOW))
        val site = android.net.Uri.parse(url).host ?: return null
        return ask(session, prompt) { done ->
            setMessage("Open $site?").setPositiveButton("Open") { _, _ -> done(prompt.confirm(AllowOrDeny.ALLOW)) }
        }
    }

    override fun onTextPrompt(session: GeckoSession, prompt: TextPrompt) = ask(session, prompt) { done ->
        val field = EditText(host).apply { setText(prompt.defaultValue) }
        setMessage(prompt.message).setView(field).setPositiveButton(android.R.string.ok) { _, _ ->
            done(prompt.confirm(field.text.toString()))
        }
    }

    override fun onChoicePrompt(session: GeckoSession, prompt: ChoicePrompt) = ask(session, prompt) { done ->
        val choices = mutableListOf<ChoicePrompt.Choice>()
        val labels = mutableListOf<String>()
        fun add(items: Array<ChoicePrompt.Choice>, group: String) {
            for (item in items) {
                if (item.disabled || item.separator) continue
                if (item.items != null) add(item.items!!, group + item.label + " / ")
                else {
                    choices.add(item)
                    labels.add(group + item.label)
                }
            }
        }
        add(prompt.choices, "")
        if (prompt.type == ChoicePrompt.Type.MULTIPLE) {
            val checked = BooleanArray(choices.size) { choices[it].selected }
            setMultiChoiceItems(labels.toTypedArray(), checked) { _, i, value -> checked[i] = value }
            setPositiveButton(android.R.string.ok) { _, _ ->
                done(prompt.confirm(choices.filterIndexed { i, _ -> checked[i] }.toTypedArray()))
            }
        } else {
            setSingleChoiceItems(labels.toTypedArray(), choices.indexOfFirst { it.selected }) { dialog, i ->
                done(prompt.confirm(choices[i]))
                dialog.dismiss()
            }
        }
    }

    override fun onColorPrompt(session: GeckoSession, prompt: ColorPrompt) = ask(session, prompt) { done ->
        val rgb = android.graphics.Color.parseColor(prompt.defaultValue ?: "#000000")
        val box = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
        val channels = listOf("Red", "Green", "Blue").mapIndexed { i, label ->
            SeekBar(host).apply {
                contentDescription = label
                max = 255
                progress = (rgb shr (16 - i * 8)) and 255
                box.addView(TextView(host).apply { text = label })
                box.addView(this)
            }
        }
        setView(box).setPositiveButton(android.R.string.ok) { _, _ ->
            done(prompt.confirm("#" + channels.joinToString("") { "%02x".format(it.progress) }))
        }
    }

    override fun onDateTimePrompt(session: GeckoSession, prompt: DateTimePrompt) = ask(session, prompt) { done ->
        val value = prompt.defaultValue.orEmpty()
        val date = runCatching { LocalDate.parse(value.take(10)) }.getOrElse { LocalDate.now() }
        val picker = DatePicker(host).apply { updateDate(date.year, date.monthValue - 1, date.dayOfMonth) }
        val time = TimePicker(host).apply {
            value.substringAfter('T').take(5).split(':').takeIf { it.size == 2 }?.let {
                hour = it[0].toInt()
                minute = it[1].toInt()
            }
        }
        val box = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            if (prompt.type != DateTimePrompt.Type.TIME) addView(picker)
            if (prompt.type == DateTimePrompt.Type.TIME || prompt.type == DateTimePrompt.Type.DATETIME_LOCAL) addView(time)
        }
        setView(ScrollView(host).apply { addView(box) }).setPositiveButton(android.R.string.ok) { _, _ ->
            val day = LocalDate.of(picker.year, picker.month + 1, picker.dayOfMonth)
            val clock = java.time.LocalTime.of(time.hour, time.minute)
            done(prompt.confirm(when (prompt.type) {
                DateTimePrompt.Type.TIME -> clock.toString()
                DateTimePrompt.Type.DATETIME_LOCAL -> day.atTime(clock).toString()
                DateTimePrompt.Type.WEEK -> day.format(DateTimeFormatter.ISO_WEEK_DATE).substringBeforeLast('-')
                DateTimePrompt.Type.MONTH -> day.toString().substringBeforeLast('-')
                else -> day.toString()
            }))
        }
    }
}
