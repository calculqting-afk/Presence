package io.github.calculatingafk.presence;

import java.util.Map;
import java.util.LinkedHashMap;
import java.util.Collections;

final class AttendanceConfirmationPolicy {
    static Map<String, String> validate(Map<String, String> payload, long now) {
        String uid = payload.get("recipientUid"), event = payload.get("eventId"), key = payload.get("key");
        String title = payload.get("title"), body = payload.get("body");
        String kind = payload.get("kind"), checkpoint = payload.get("checkpointId");
        String suffix = "checkin-confirmed".equals(kind) ? "in" : "checkout-confirmed".equals(kind) ? "out"
            : "during-confirmed".equals(kind) && checkpoint != null && checkpoint.matches("[A-Za-z0-9_-]{1,128}") ? "during_" + checkpoint : null;
        long expiresAt;
        try { expiresAt = Long.parseLong(payload.get("expiresAt")); }
        catch (Exception error) { throw new IllegalArgumentException("Invalid receipt expiry"); }
        if (!"true".equals(payload.get("presenceAttendance")) || suffix == null
            || uid == null || !uid.matches("[A-Za-z0-9_-]{1,128}")
            || event == null || !event.matches("[A-Za-z0-9_-]{1,128}")
            || !(uid + "_" + event + "_" + suffix).equals(key) || expiresAt <= now
            || title == null || title.trim().isEmpty() || title.length() > 160
            || body == null || body.trim().isEmpty() || body.length() > 1024) {
            throw new IllegalArgumentException("Invalid attendance confirmation");
        }
        Map<String, String> result = new LinkedHashMap<>();
        for (String field : new String[] {"presenceAttendance", "kind", "recipientUid", "eventId", "key", "expiresAt", "title", "body"}) {
            result.put(field, payload.get(field));
        }
        result.put("google.message_id", key);
        if ("during-confirmed".equals(kind)) result.put("checkpointId", checkpoint);
        return Collections.unmodifiableMap(result);
    }
}
