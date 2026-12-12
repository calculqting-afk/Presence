package io.github.calculatingafk.presence;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.HashMap;
import java.util.Map;

/** Displays only an attendance receipt already validated by the active JS session. */
@CapacitorPlugin(name = "AttendanceConfirmation")
public class AttendanceConfirmationPlugin extends Plugin {
    private static final String CHANNEL = "attendance-updates";

    private void result(PluginCall call, boolean displayed) {
        JSObject value = new JSObject();
        value.put("displayed", displayed);
        call.resolve(value);
    }

    @PluginMethod public void show(PluginCall call) {
        try {
            Map<String, String> input = new HashMap<>();
            for (String field : new String[] {"presenceAttendance", "kind", "recipientUid", "eventId", "key", "expiresAt", "title", "body", "checkpointId"}) {
                input.put(field, call.getString(field, ""));
            }
            Map<String, String> receipt = AttendanceConfirmationPolicy.validate(input, System.currentTimeMillis());
            NotificationManagerCompat manager = NotificationManagerCompat.from(getContext());
            if (!manager.areNotificationsEnabled() || (Build.VERSION.SDK_INT >= 33
                && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)) {
                result(call, false); return;
            }
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationManager channels = getContext().getSystemService(NotificationManager.class);
                NotificationChannel existing = channels.getNotificationChannel(CHANNEL);
                if (existing == null) {
                    NotificationChannel channel = new NotificationChannel(CHANNEL, "Attendance updates", NotificationManager.IMPORTANCE_HIGH);
                    channel.enableVibration(true);
                    channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
                    channels.createNotificationChannel(channel);
                } else if (existing.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                    result(call, false); return;
                }
            }
            Intent open = getContext().getPackageManager().getLaunchIntentForPackage(getContext().getPackageName());
            if (open == null) { result(call, false); return; }
            open.setPackage(getContext().getPackageName());
            open.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            open.setData(Uri.parse("presence://attendance-confirmation/" + Uri.encode(receipt.get("key"))));
            for (Map.Entry<String, String> extra : receipt.entrySet()) open.putExtra(extra.getKey(), extra.getValue());
            PendingIntent tap = PendingIntent.getActivity(getContext(), 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification notification = new NotificationCompat.Builder(getContext(), CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_attendance)
                .setContentTitle(receipt.get("title"))
                .setContentText(receipt.get("body"))
                .setStyle(new NotificationCompat.BigTextStyle().bigText(receipt.get("body")))
                .setContentIntent(tap)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .build();
            // Same tag/id as the background FCM notification: replace a retry,
            // rather than creating a second tray entry for the same receipt.
            manager.notify("receipt-" + receipt.get("key"), 0, notification);
            result(call, true);
        } catch (SecurityException blocked) {
            result(call, false);
        } catch (Exception invalid) {
            call.reject("Unable to display attendance confirmation.");
        }
    }
}
