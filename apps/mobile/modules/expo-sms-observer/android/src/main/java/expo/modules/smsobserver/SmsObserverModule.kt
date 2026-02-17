package expo.modules.smsobserver

import android.content.ContentResolver
import android.content.Context
import android.database.ContentObserver
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SmsObserverModule : Module() {

  companion object {
    private const val TAG = "SmsObserver"
  }

  private val smsUri: Uri = Uri.parse("content://sms")

  private var observer: ContentObserver? = null
  private var lastSeenId: Long = -1L
  private var observing = false
  private var startError: String? = null

  // Debounce: ContentObserver fires multiple times per SMS insert
  private val handler = Handler(Looper.getMainLooper())
  private var pendingRunnable: Runnable? = null
  private val debounceMs = 500L

  /**
   * Resolve a stable Android Context.
   *
   * appContext.reactContext is a WeakReference<ReactApplicationContext> that
   * returns null in Expo SDK 54 bridgeless / New Architecture mode. We try
   * multiple fallbacks in priority order.
   */
  private fun resolveContext(): Context? {
    // 1. Try reactContext first (classic bridge architecture)
    val ctx: Context? = try {
      appContext.reactContext
    } catch (e: Exception) {
      Log.w(TAG, "reactContext threw: ${e.message}")
      null
    }

    if (ctx != null) {
      Log.d(TAG, "Using reactContext (${ctx.javaClass.simpleName})")
      return ctx
    }

    // 2. Bridgeless fallback: current Activity's applicationContext.
    //    In New Architecture / bridgeless mode, appContext.currentActivity is
    //    reliably non-null during normal operation and gives us a stable Context.
    val activityCtx: Context? = try {
      appContext.currentActivity?.applicationContext
    } catch (e: Exception) {
      Log.w(TAG, "currentActivity?.applicationContext failed: ${e.message}")
      null
    }

    if (activityCtx != null) {
      Log.d(TAG, "Using activity applicationContext (bridgeless fallback)")
      return activityCtx
    }

    // 3. Last resort: reflection on AppContext for getApplicationContext()
    //    (works on some expo-modules-core versions that expose it)
    val appCtx: Context? = try {
      @Suppress("UNCHECKED_CAST")
      val method = appContext.javaClass.getMethod("getApplicationContext")
      method.invoke(appContext) as? Context
    } catch (e: Exception) {
      Log.w(TAG, "getApplicationContext via reflection failed: ${e.message}")
      null
    }

    if (appCtx != null) {
      Log.d(TAG, "Using applicationContext via reflection")
      return appCtx
    }

    Log.e(TAG, "No context available — cannot register ContentObserver")
    return null
  }

  override fun definition() = ModuleDefinition {

    Name("SmsObserver")

    Events("onSmsReceived")

    Function("startSmsObserving") {
      if (!observing) {
        startError = null

        val ctx = resolveContext()
        if (ctx == null) {
          startError = "NO_CONTEXT"
          Log.e(TAG, "startObserving: no Context available (reactContext=null, applicationContext=null)")
          return@Function mapOf(
            "success" to false,
            "error" to "NO_CONTEXT",
            "message" to "Neither reactContext nor applicationContext available"
          )
        }

        try {
          val resolver = ctx.contentResolver

          // Snapshot the current max _id so we only emit truly new messages
          lastSeenId = queryMaxId(resolver)
          Log.d(TAG, "startObserving: lastSeenId=$lastSeenId")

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
          Log.i(TAG, "startObserving: ContentObserver registered successfully")

          return@Function mapOf(
            "success" to true,
            "lastSeenId" to lastSeenId,
            "contextType" to ctx.javaClass.simpleName
          )
        } catch (e: SecurityException) {
          startError = "SECURITY_EXCEPTION: ${e.message}"
          Log.e(TAG, "startObserving: SecurityException — READ_SMS may not be granted", e)
          return@Function mapOf(
            "success" to false,
            "error" to "SECURITY_EXCEPTION",
            "message" to (e.message ?: "SecurityException")
          )
        } catch (e: Exception) {
          startError = "EXCEPTION: ${e.message}"
          Log.e(TAG, "startObserving: unexpected error", e)
          return@Function mapOf(
            "success" to false,
            "error" to "EXCEPTION",
            "message" to (e.message ?: "Unknown error")
          )
        }
      }

      // Already observing
      mapOf("success" to true, "alreadyActive" to true)
    }

    Function("stopSmsObserving") {
      teardown()
      null
    }

    Function("isObserving") {
      observing
    }

    Function("getLastError") {
      startError
    }

    /**
     * Polling fallback: read SMS messages newer than the given ID.
     * Used when ContentObserver fails (Android 14+ restrictions) or as
     * a belt-and-suspenders check on app foreground.
     */
    Function("pollNewMessages") { sinceId: Long ->
      val ctx = resolveContext()
      if (ctx == null) {
        Log.e(TAG, "pollNewMessages: no context")
        return@Function emptyList<Map<String, Any>>()
      }

      try {
        val resolver = ctx.contentResolver
        val results = mutableListOf<Map<String, Any>>()

        resolver.query(
          smsUri,
          arrayOf("_id", "address", "body", "type", "date", "thread_id"),
          "_id > ?",
          arrayOf(sinceId.toString()),
          "_id ASC"
        )?.use { cursor ->
          while (cursor.moveToNext()) {
            val id = cursor.getLong(0)
            results.add(mapOf(
              "id" to id,
              "address" to (cursor.getString(1) ?: ""),
              "body" to (cursor.getString(2) ?: ""),
              "type" to cursor.getInt(3),
              "date" to cursor.getLong(4),
              "threadId" to cursor.getLong(5),
            ))
          }
        }

        Log.d(TAG, "pollNewMessages: found ${results.size} messages since id=$sinceId")
        results
      } catch (e: SecurityException) {
        Log.e(TAG, "pollNewMessages: SecurityException", e)
        emptyList<Map<String, Any>>()
      } catch (e: Exception) {
        Log.e(TAG, "pollNewMessages: error", e)
        emptyList<Map<String, Any>>()
      }
    }

    /**
     * Get the current max SMS _id (high-water mark for polling).
     */
    Function("getMaxSmsId") {
      val ctx = resolveContext()
      if (ctx == null) return@Function -1L

      try {
        queryMaxId(ctx.contentResolver)
      } catch (e: Exception) {
        Log.e(TAG, "getMaxSmsId: error", e)
        -1L
      }
    }

    OnDestroy {
      teardown()
    }
  }

  // ── Private helpers ──────────────────────────────────────────────

  private fun teardown() {
    pendingRunnable?.let { handler.removeCallbacks(it) }
    pendingRunnable = null

    observer?.let { obs ->
      try {
        val ctx = resolveContext()
        ctx?.contentResolver?.unregisterContentObserver(obs)
      } catch (_: Exception) {}
    }
    observer = null
    observing = false
  }

  private fun queryMaxId(resolver: ContentResolver): Long {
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

  private fun processNewMessages(resolver: ContentResolver) {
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
      Log.w(TAG, "processNewMessages failed", e)
    }
  }
}
