package com.soundgig.app

import androidx.compose.ui.graphics.Color

data class StagePalette(
    val bg: Color,
    val surface: Color,
    val surfaceElevated: Color,
    val border: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val accent: Color,
    val onAccent: Color,
    val emerald: Color,
    val danger: Color,
    val keyWhite: Color,
    val keyBlack: Color,
    val keyActive: Color
)

val DarkStagePalette = StagePalette(
    bg = Color(0xFF101216),
    surface = Color(0xFF181B21),
    surfaceElevated = Color(0xFF22262F),
    border = Color(0xFF323846),
    textPrimary = Color(0xFFF3F5F8),
    textSecondary = Color(0xFFB4BDCB),
    accent = Color(0xFFE5A00D),
    onAccent = Color(0xFF101216),
    emerald = Color(0xFF22C55E),
    danger = Color(0xFFEF4444),
    keyWhite = Color(0xFFECEFF4),
    keyBlack = Color(0xFF16181D),
    keyActive = Color(0xFFE5A00D)
)

val SunlightStagePalette = StagePalette(
    bg = Color(0xFFF1F5F9),
    surface = Color(0xFFFFFFFF),
    surfaceElevated = Color(0xFFE2E8F0),
    border = Color(0xFF94A3B8),
    textPrimary = Color(0xFF0F172A),
    textSecondary = Color(0xFF334155),
    accent = Color(0xFFB45309),
    onAccent = Color(0xFFFFFFFF),
    emerald = Color(0xFF15803D),
    danger = Color(0xFFDC2626),
    keyWhite = Color(0xFFFFFFFF),
    keyBlack = Color(0xFF0F172A),
    keyActive = Color(0xFFD97706)
)
