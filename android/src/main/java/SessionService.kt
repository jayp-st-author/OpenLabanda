package studio.openlabanda.app

import android.app.*
import android.content.Intent
import android.content.pm.ServiceInfo.*
import android.os.PowerManager

class SessionService : Service() {
    companion object {
        var timedOut: (() -> Unit)? = null
    }

    private val cpu by lazy {
        getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OpenLabanda:studio")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val types = intent?.getIntExtra("types", 0) ?: 0
        if (types == 0) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        val channel = NotificationChannel("studio", "Studio", NotificationManager.IMPORTANCE_LOW)
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        val open = PendingIntent.getActivity(this, 0, Intent(this, Studio::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, channel.id)
            .setSmallIcon(R.drawable.flower)
            .setContentTitle("OpenLabanda.Studio")
            .setContentText(if (types and FOREGROUND_SERVICE_TYPE_DATA_SYNC != 0) "Moving songs" else "Playing music")
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true).build()
        try {
            startForeground(1, notification, types)
            if (!cpu.isHeld) cpu.acquire()
        } catch (_: IllegalStateException) {
            onTimeout(startId, types)
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        stopSelf()
        timedOut?.invoke()
    }

    override fun onDestroy() {
        if (cpu.isHeld) cpu.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent) = null
}