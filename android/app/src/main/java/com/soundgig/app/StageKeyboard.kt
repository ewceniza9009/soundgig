package com.soundgig.app

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import kotlin.math.floor

private fun isBlack(note: Int) = (note % 12) in listOf(1, 3, 6, 8, 10)

@Composable
fun StageKeyboard(
    palette: StagePalette,
    startMidi: Int = 48, // C3..C6 (37 keys for crisp portable touch targets)
    endMidi: Int = 84,
    modifier: Modifier = Modifier
) {
    val activeNotes = remember { mutableStateMapOf<Int, Boolean>() }
    val pointerNotes = remember { mutableMapOf<Long, Int>() }

    val whiteNotes = remember(startMidi, endMidi) {
        (startMidi..endMidi).filter { !isBlack(it) }
    }

    Canvas(
        modifier = modifier
            .fillMaxSize()
            .pointerInput(startMidi, endMidi) {
                awaitPointerEventScope {
                    while (true) {
                        val event = awaitPointerEvent()
                        val w = size.width.toFloat()
                        val h = size.height.toFloat()
                        val whiteW = w / whiteNotes.size.coerceAtLeast(1)

                        fun hitTest(pos: Offset): Int? {
                            if (pos.x < 0 || pos.x > w || pos.y < 0 || pos.y > h) return null
                            val wIdx = floor(pos.x / whiteW).toInt().coerceIn(0, whiteNotes.lastIndex)
                            val wNote = whiteNotes[wIdx]
                            if (pos.y < h * 0.58f) {
                                // Check black key on left or right
                                val relX = pos.x - wIdx * whiteW
                                if (relX > whiteW * 0.65f && wNote + 1 <= endMidi && isBlack(wNote + 1)) {
                                    return wNote + 1
                                }
                                if (relX < whiteW * 0.35f && wNote - 1 >= startMidi && isBlack(wNote - 1)) {
                                    return wNote - 1
                                }
                            }
                            return wNote
                        }

                        for (change in event.changes) {
                            val id = change.id.value
                            if (event.type == PointerEventType.Release || !change.pressed) {
                                pointerNotes.remove(id)?.let { prev ->
                                    if (!pointerNotes.values.contains(prev)) {
                                        activeNotes.remove(prev)
                                        NativeAudio.noteOff(prev)
                                    }
                                }
                            } else {
                                val note = hitTest(change.position)
                                val prev = pointerNotes[id]
                                if (note != prev) {
                                    if (prev != null && !pointerNotes.filterKeys { it != id }.values.contains(prev)) {
                                        activeNotes.remove(prev)
                                        NativeAudio.noteOff(prev)
                                    }
                                    if (note != null) {
                                        pointerNotes[id] = note
                                        if (activeNotes[note] != true) {
                                            activeNotes[note] = true
                                            NativeAudio.noteOn(note, 108)
                                        }
                                    } else {
                                        pointerNotes.remove(id)
                                    }
                                }
                            }
                            change.consume()
                        }
                    }
                }
            }
    ) {
        val whiteW = size.width / whiteNotes.size.coerceAtLeast(1)
        val keyH = size.height

        whiteNotes.forEachIndexed { idx, note ->
            val x = idx * whiteW
            val active = activeNotes[note] == true
            drawRoundRect(
                color = if (active) palette.keyActive else palette.keyWhite,
                topLeft = Offset(x + 1f, 0f),
                size = Size(whiteW - 2f, keyH),
                cornerRadius = CornerRadius(6f, 6f)
            )
        }

        whiteNotes.forEachIndexed { idx, note ->
            val next = note + 1
            if (next <= endMidi && isBlack(next)) {
                val bw = whiteW * 0.64f
                val x = (idx + 0.68f) * whiteW
                val active = activeNotes[next] == true
                drawRoundRect(
                    color = if (active) palette.keyActive else palette.keyBlack,
                    topLeft = Offset(x, 0f),
                    size = Size(bw, keyH * 0.58f),
                    cornerRadius = CornerRadius(5f, 5f)
                )
            }
        }
    }
}
