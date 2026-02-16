package expo.modules.smsobserver

import android.database.ContentObserver
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.Telephony
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SmsObserverModule : Module() {

  private val smsUri: Uri = Uri.parse("content://sms")

  private var observer: ContentObserver? = null
  private var lastSeenId: Long = -1L
  private var observing = false

  // Debounce: ContentObserver fires multiple times per SMS insert
  private val handler = Handler(Looper.getMainLooper())
  private var pendingRunnable: Runnable? = null
  private val debounceMs = 500L

  override fun definition() = ModuleDefinition {

    Name("SmsObserver")

    Events("onSmsReceived")

    Function("startObserving") {
      if (!observing) {
        val ctx = appContext.reactContext
        if (ctx != null) {
          val resolver = ctx.contentResolver

          // Snapshot the current max _id so we only emit truly new messages
          lastSeenId = queryMaxId(resolver)

          observer = object : ContentObserver(handler) {
            override fun onChange(selfChange: Boolean) {
              // Debounce: cancel any pending check, schedule a new one
              pendingRunnable?.let { handler.removeCallbacks(it) }
              pendingRunnable = Runnable { processNewMessages(resolver) }
              handler.postDelayed(pendingRunnable!!, debounceMs)
            }
          }

          resolver.registerContentObserver(smsUri, true, observer!!)
          observing = true
        }
      }
      null
    }

    Function("stopObserving") {
      teardown()
      null
    }

    Function("isObserving") {
      observing
    }

    OnDestroy {
      teardown()
    }
  }

  // ── Private helpers ──────────────────────────────────────────────

  private fun teardown() {
    pendingRunnable?.let { handler.removeCallbacks(it) }
    pendingRunnable = null

    observer?.let {
      try {
        val ctx = appContext.reactContext
        ctx?.contentResolver?.unregisterContentObserver(it)
      } catch (_: Exception) {}
    }
    observer = null
    observing = false
  }

  private fun queryMaxId(resolver: android.content.ContentResolver): Long {
    return try {
      resolver.query(
        smsUri,
        arrayOf("_id"),
        null,
        null,
        "_id DESC LIMIT 1"
      )?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getLong(0) else 0L
      } ?: 0L
    } catch (_: Exception) {
      0L
    }
  }

  private fun processNewMessages(resolver: android.content.ContentResolver) {
    try {
      val cursor = resolver.query(
        smsUri,
        arrayOf("_id", "address", "body", "type", "date", "thread_id"),
        "_id > ?",
        arrayOf(lastSeenId.toString()),
        "_id ASC"
      ) ?: return

      cursor.use {
        while (it.moveToNext()) {
          val id = it.getLong(0)
          val address = it.getString(1) ?: ""
          val body = it.getString(2) ?: ""
          val type = it.getInt(3)       // 1 = received, 2 = sent
          val date = it.getLong(4)
          val threadId = it.getLong(5)

          // Advance high-water mark
          if (id > lastSeenId) lastSeenId = id

          sendEvent("onSmsReceived", mapOf(
            "id" to id,
            "address" to address,
            "body" to body,
            "type" to type,
            "date" to date,
            "threadId" to threadId,
          ))
        }
      }
    } catch (e: Exception) {
      // If READ_SMS was revoked mid-flight, just stop
      android.util.Log.w("SmsObserver", "processNewMessages failed", e)
    }
  }
}
