import fs from 'node:fs';
import path from 'node:path';
import {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
  type AndroidManifest,
  type ConfigPlugin,
} from 'expo/config-plugins';

const PACKAGE_NAME = 'com.cachernews.app';
const SERVICE_NAME = '.FlightSyncForegroundService';

const FLIGHT_SYNC_SERVICE_KT = `package ${PACKAGE_NAME}

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.annotation.Keep
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

@Keep
class FlightSyncForegroundService : Service() {

  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action ?: ACTION_START
    if (action == ACTION_STOP) {
      stopSyncService()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_TITLE) ?: "CacherNews Flight Sync"
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: "Downloading stories and articles for offline reading..."
    val progress = intent?.getIntExtra(EXTRA_PROGRESS, 0) ?: 0
    val max = intent?.getIntExtra(EXTRA_MAX, 0) ?: 0

    ensureChannel(this)
    val notification = buildNotification(this, title, text, progress, max)

    try {
      val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      } else {
        0
      }
      ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, serviceType)
      isRunning = true
      acquireLocks()
    } catch (e: Exception) {
      Log.w(TAG, "Failed to enter foreground state for Flight Sync", e)
      stopSyncService()
    }

    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    Log.w(TAG, "Foreground dataSync timeout reached; stopping FlightSyncForegroundService")
    stopSyncService()
  }

  override fun onDestroy() {
    isRunning = false
    releaseLocks()
    super.onDestroy()
  }

  private fun stopSyncService() {
    isRunning = false
    releaseLocks()
    try {
      ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    } catch (_: Exception) {
      // Ignore if not currently in foreground
    }
    stopSelf()
  }

  private fun acquireLocks() {
    try {
      if (wakeLock == null) {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CacherNews:FlightSyncWakeLock")?.apply {
          setReferenceCounted(false)
        }
      }
      wakeLock?.let { lock ->
        if (!lock.isHeld) {
          lock.acquire(MAX_WAKE_LOCK_MS)
        }
      }
    } catch (e: Exception) {
      Log.w(TAG, "Unable to acquire wake lock", e)
    }

    try {
      if (wifiLock == null) {
        val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          WifiManager.WIFI_MODE_FULL_LOW_LATENCY
        } else {
          @Suppress("DEPRECATION")
          WifiManager.WIFI_MODE_FULL_HIGH_PERF
        }
        wifiLock = wm?.createWifiLock(mode, "CacherNews:FlightSyncWifiLock")?.apply {
          setReferenceCounted(false)
        }
      }
      wifiLock?.let { lock ->
        if (!lock.isHeld) {
          lock.acquire()
        }
      }
    } catch (e: Exception) {
      Log.w(TAG, "Unable to acquire Wi-Fi lock", e)
    }
  }

  private fun releaseLocks() {
    try {
      wakeLock?.let { lock ->
        if (lock.isHeld) {
          lock.release()
        }
      }
    } catch (_: Exception) {
      // Ignore release errors
    } finally {
      wakeLock = null
    }

    try {
      wifiLock?.let { lock ->
        if (lock.isHeld) {
          lock.release()
        }
      }
    } catch (_: Exception) {
      // Ignore release errors
    } finally {
      wifiLock = null
    }
  }

  companion object {
    private const val TAG = "FlightSyncService"
    const val CHANNEL_ID = "cachernews_flight_sync"
    const val NOTIFICATION_ID = 4107
    const val ACTION_START = "${PACKAGE_NAME}.action.START_FLIGHT_SYNC"
    const val ACTION_STOP = "${PACKAGE_NAME}.action.STOP_FLIGHT_SYNC"
    const val EXTRA_TITLE = "title"
    const val EXTRA_TEXT = "text"
    const val EXTRA_PROGRESS = "progress"
    const val EXTRA_MAX = "max"
    private const val MAX_WAKE_LOCK_MS = 45L * 60L * 1000L

    @Volatile
    private var isRunning: Boolean = false

    fun markStopped() {
      isRunning = false
    }

    fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      if (manager.getNotificationChannel(CHANNEL_ID) != null) return

      val channel = NotificationChannel(
        CHANNEL_ID,
        "Flight Sync Downloads",
        NotificationManager.IMPORTANCE_LOW
      ).apply {
        description = "Shows progress while CacherNews downloads stories and articles for offline reading."
        setSound(null, null)
        enableVibration(false)
        setShowBadge(false)
      }
      manager.createNotificationChannel(channel)
    }

    fun buildNotification(
      context: Context,
      title: String,
      text: String,
      progress: Int,
      max: Int
    ): Notification {
      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val pendingIntentFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      } else {
        PendingIntent.FLAG_UPDATE_CURRENT
      }
      val contentIntent = launchIntent?.let {
        PendingIntent.getActivity(context, 0, it, pendingIntentFlags)
      }

      val safeMax = max.coerceAtLeast(0)
      val safeProgress = progress.coerceIn(0, if (safeMax > 0) safeMax else 0)

      val builder = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(android.R.drawable.stat_sys_download)
        .setContentTitle(title)
        .setContentText(text)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setCategory(NotificationCompat.CATEGORY_PROGRESS)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .setProgress(safeMax, safeProgress, safeMax == 0)

      if (contentIntent != null) {
        builder.setContentIntent(contentIntent)
      }

      return builder.build()
    }

    fun updateNotificationIfRunning(
      context: Context,
      title: String,
      text: String,
      progress: Int,
      max: Int
    ) {
      if (!isRunning) return
      try {
        ensureChannel(context)
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        manager.notify(NOTIFICATION_ID, buildNotification(context, title, text, progress, max))
      } catch (e: Exception) {
        Log.w(TAG, "Failed to update Flight Sync notification", e)
      }
    }
  }
}
`;

const FLIGHT_SYNC_MODULE_KT = `package ${PACKAGE_NAME}

import android.content.Intent
import android.util.Log
import androidx.annotation.Keep
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

@Keep
class FlightSyncServiceModule(
  private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "FlightSyncService"

  @ReactMethod
  fun start(title: String, text: String, progress: Int, max: Int, promise: Promise) {
    try {
      val intent = Intent(reactContext, FlightSyncForegroundService::class.java).apply {
        action = FlightSyncForegroundService.ACTION_START
        putExtra(FlightSyncForegroundService.EXTRA_TITLE, title)
        putExtra(FlightSyncForegroundService.EXTRA_TEXT, text)
        putExtra(FlightSyncForegroundService.EXTRA_PROGRESS, progress)
        putExtra(FlightSyncForegroundService.EXTRA_MAX, max)
      }
      ContextCompat.startForegroundService(reactContext, intent)
      promise.resolve(true)
    } catch (e: Exception) {
      Log.w("FlightSyncServiceModule", "Could not start foreground service", e)
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun update(title: String, text: String, progress: Int, max: Int, promise: Promise) {
    try {
      FlightSyncForegroundService.updateNotificationIfRunning(
        reactContext,
        title,
        text,
        progress,
        max
      )
      promise.resolve(true)
    } catch (e: Exception) {
      Log.w("FlightSyncServiceModule", "Could not update foreground notification", e)
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun stop(promise: Promise) {
    try {
      FlightSyncForegroundService.markStopped()
      val intent = Intent(reactContext, FlightSyncForegroundService::class.java)
      reactContext.stopService(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      Log.w("FlightSyncServiceModule", "Could not stop foreground service", e)
      promise.resolve(false)
    }
  }
}
`;

const FLIGHT_SYNC_PACKAGE_KT = `package ${PACKAGE_NAME}

import androidx.annotation.Keep
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

@Keep
class FlightSyncServicePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(FlightSyncServiceModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`;

function ensureForegroundServiceInManifest(manifest: AndroidManifest): AndroidManifest {
  const applications = manifest.manifest.application;
  if (!applications || applications.length === 0) {
    return manifest;
  }

  const application = applications[0]!;
  const services = application.service ?? [];
  const exists = services.some(
    (svc) => svc.$?.['android:name'] === SERVICE_NAME || svc.$?.['android:name'] === `${PACKAGE_NAME}${SERVICE_NAME}`
  );

  if (!exists) {
    services.push({
      $: {
        'android:name': SERVICE_NAME,
        'android:exported': 'false',
        'android:foregroundServiceType': 'dataSync',
      },
    });
    application.service = services;
  }

  return manifest;
}

const withFlightSyncForegroundService: ConfigPlugin = (config) => {
  config = withAndroidManifest(config, (modConfig) => {
    modConfig.modResults = ensureForegroundServiceInManifest(modConfig.modResults);
    return modConfig;
  });

  config = withMainApplication(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (!contents.includes('add(FlightSyncServicePackage())')) {
      const anchor = 'PackageList(this).packages.apply {';
      if (!contents.includes(anchor)) {
        throw new Error(
          'withFlightSyncForegroundService: could not locate PackageList(this).packages.apply in MainApplication.kt'
        );
      }
      modConfig.modResults.contents = contents.replace(
        anchor,
        `${anchor}\n          add(FlightSyncServicePackage())`
      );
    }
    return modConfig;
  });

  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const packagePath = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        ...PACKAGE_NAME.split('.')
      );
      fs.mkdirSync(packagePath, { recursive: true });
      fs.writeFileSync(path.join(packagePath, 'FlightSyncForegroundService.kt'), FLIGHT_SYNC_SERVICE_KT, 'utf8');
      fs.writeFileSync(path.join(packagePath, 'FlightSyncServiceModule.kt'), FLIGHT_SYNC_MODULE_KT, 'utf8');
      fs.writeFileSync(path.join(packagePath, 'FlightSyncServicePackage.kt'), FLIGHT_SYNC_PACKAGE_KT, 'utf8');
      return modConfig;
    },
  ]);

  return config;
};

export default withFlightSyncForegroundService;
