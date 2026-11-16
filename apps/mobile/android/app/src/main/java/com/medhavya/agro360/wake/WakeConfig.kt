package com.medhavya.agro360.wake

import android.content.res.AssetManager
import org.json.JSONObject

/**
 * Engine numbers come from assets/wake/wake-config.json, generated from apps/mobile/src/wake-config.mjs
 * (the one place thresholds are edited). Per-phrase boost/threshold are in assets/wake/keywords.txt.
 */
data class WakeConfig(
    val sampleRate: Int,
    val chunkMs: Int,
    val cooldownMs: Long,
    val numThreads: Int,
    val maxActivePaths: Int,
    val numTrailingBlanks: Int,
    val keywordsScore: Float,
    val keywordsThreshold: Float,
) {
    companion object {
        const val MODEL_DIR = "wake/model/"
        const val KEYWORDS = "wake/keywords.txt"

        fun load(assets: AssetManager): WakeConfig {
            val text = assets.open("wake/wake-config.json").bufferedReader().use { it.readText() }
            val j = JSONObject(text)
            return WakeConfig(
                sampleRate = j.getInt("sampleRate"),
                chunkMs = j.getInt("chunkMs"),
                cooldownMs = j.getLong("cooldownMs"),
                numThreads = j.getInt("numThreads"),
                maxActivePaths = j.getInt("maxActivePaths"),
                numTrailingBlanks = j.getInt("numTrailingBlanks"),
                keywordsScore = j.getDouble("keywordsScore").toFloat(),
                keywordsThreshold = j.getDouble("keywordsThreshold").toFloat(),
            )
        }
    }
}
