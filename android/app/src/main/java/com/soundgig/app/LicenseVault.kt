package com.soundgig.app

import android.content.Context
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.security.KeyStore
import java.util.Base64
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * OS-backed Android entitlement vault.
 *
 * The WebView can only send a signed license document or ask for the current
 * snapshot. Every Pro decision is made by shared native Rust verification, and
 * the vault record itself is sealed with an Android Keystore AES-GCM key.
 */
object LicenseVault {
    private const val PREFS_NAME = "soundgig_license_vault"
    private const val KEY_ALIAS = "soundgig_license_vault_key_v1"
    private const val FIELD_CIPHERTEXT = "sealed_vault"
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val GCM_TAG_BITS = 128
    private const val IV_BYTES = 12

    private val machineCodeCache = AtomicReference<String?>(null)

    fun machineCode(context: Context): String {
        machineCodeCache.get()?.let { return it }
        val androidId = Settings.Secure.getString(
            context.contentResolver,
            Settings.Secure.ANDROID_ID
        )
        if (androidId.isNullOrBlank()) return ""
        val code = NativeAudio.androidMachineCode(androidId)
        if (code.isNotEmpty()) machineCodeCache.set(code)
        return code
    }

    fun normalizeLicenseJson(code: String): String {
        val trimmed = code.trim()
        if (trimmed.startsWith("{")) return trimmed
        val cleaned = trimmed.filter {
            it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' ||
                it == '-' || it == '_' || it == '+' || it == '/' || it == '='
        }
        if (cleaned.isEmpty()) return ""
        val padded = when (cleaned.length % 4) {
            0 -> cleaned
            2 -> "$cleaned=="
            3 -> "$cleaned="
            else -> return ""
        }
        return try {
            String(Base64.getUrlDecoder().decode(padded), Charsets.UTF_8)
        } catch (_: Exception) {
            try {
                String(Base64.getDecoder().decode(padded), Charsets.UTF_8)
            } catch (_: Exception) {
                ""
            }
        }
    }

    fun readJson(context: Context): String {
        val encoded = prefs(context).getString(FIELD_CIPHERTEXT, null) ?: return emptyVault()
        return try {
            val combined = Base64.getDecoder().decode(encoded)
            if (combined.size <= IV_BYTES) return tamperedVault()
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE,
                secretKey(),
                GCMParameterSpec(GCM_TAG_BITS, combined.copyOfRange(0, IV_BYTES))
            )
            val plain = cipher.doFinal(combined, IV_BYTES, combined.size - IV_BYTES)
            val obj = JSONObject(String(plain, Charsets.UTF_8))
            if (obj.optInt("version", -1) != 1) tamperedVault() else obj.toString()
        } catch (_: Exception) {
            tamperedVault()
        }
    }

    fun writeJson(context: Context, vaultJson: String) {
        // Let Android Keystore generate the GCM IV. Caller-provided IVs are rejected
        // when randomized encryption is required (the default for hardware-backed keys).
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val iv = cipher.iv
        val cipherText = cipher.doFinal(vaultJson.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(iv.size + cipherText.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(cipherText, 0, combined, iv.size, cipherText.size)
        prefs(context).edit()
            .putString(FIELD_CIPHERTEXT, Base64.getEncoder().encodeToString(combined))
            .apply()
    }

    /** Verifies via native code and returns the camelCase entitlement snapshot. */
    fun entitlementJson(context: Context): String {
        val machineCode = machineCode(context)
        if (machineCode.isEmpty()) return ""
        val vaultJson = readJson(context)
        val now = System.currentTimeMillis() / 1000L
        val result = NativeAudio.licenseEntitlementJson(vaultJson, machineCode, now)
        if (result.isEmpty()) return ""

        // Persist the native clock anchor only when state changes or time advances >= 60s.
        runCatching {
            val snapshot = JSONObject(result)
            val vault = JSONObject(vaultJson)
            val prevLastSeen = vault.optLong("lastSeenUnix", 0L)
            val nextLastSeen = snapshot.optLong("lastSeenUnix", now)
            val prevTrial = if (vault.isNull("trialStartedUnix")) null else vault.optLong("trialStartedUnix")
            val nextTrial = if (snapshot.isNull("trialStartedUnix")) null else snapshot.getLong("trialStartedUnix")
            if (prevTrial != nextTrial || (nextLastSeen - prevLastSeen) >= 60L) {
                vault.put("version", 1)
                vault.put("lastSeenUnix", nextLastSeen)
                vault.put("trialStartedUnix", nextTrial ?: JSONObject.NULL)
                writeJson(context, vault.toString())
            }
        }
        return result
    }

    fun storeLicenseJson(context: Context, licenseJson: String) {
        val vault = JSONObject(readJson(context))
        vault.put("version", 1)
        vault.put("licenseJson", licenseJson)
        vault.put("tampered", false)
        vault.put("lastSeenUnix", System.currentTimeMillis() / 1000L)
        writeJson(context, vault.toString())
    }

    fun clearLicense(context: Context) {
        val vault = JSONObject(readJson(context))
        vault.put("version", 1)
        vault.put("licenseJson", JSONObject.NULL)
        // Preserve existing tampered flag so clearing a license can never mint a fresh trial.
        vault.put("lastSeenUnix", maxOf(vault.optLong("lastSeenUnix", 0L), System.currentTimeMillis() / 1000L))
        writeJson(context, vault.toString())
    }

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).also { it.load(null) }
        val existing = keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry
        if (existing != null) return existing.secretKey
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(false)
                .build()
        )
        return generator.generateKey()
    }

    private fun emptyVault(): String =
        """{"version":1,"licenseJson":null,"trialStartedUnix":null,"lastSeenUnix":0,"tampered":false}"""

    private fun tamperedVault(): String =
        """{"version":1,"licenseJson":null,"trialStartedUnix":null,"lastSeenUnix":${System.currentTimeMillis() / 1000L},"tampered":true}"""
}
