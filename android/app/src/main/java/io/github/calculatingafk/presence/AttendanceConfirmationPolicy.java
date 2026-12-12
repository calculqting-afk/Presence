package io.github.calculatingafk.presence;

import java.util.Map;
import java.util.LinkedHashMap;
import java.util.Collections;

final class AttendanceConfirmationPolicy {
    static Map<String, String> validate(Map<String, String> payload, long now) {
        String uid = payload.get("recipientUid"), event = payload.get("eventId"), key = payload.get("key");
        String title = payload.get("title"), body = payload.get("body");
        long expiresAt;
        try { expiresAt = Long.parseLong(payload.get("expiresAt")); }
        catch (Exception error) { throw new IllegalArgumentException("Invalid receipt expiry"); }
        if (!"true".equals(payload.get("presenceAttendance")) || !"checkin-confirmed".equals(payload.get("kind"))
            || uid == null || !uid.matches("[A-Za-z0-9_-]{1,128}")
            || event == null || !event.matches("[A-Za-z0-9_-]{1,128}")
            || !(uid + "_" + event + "_in").equals(key) || expiresAt <= now
            || title == null || title.trim().isEmpty() || title.length() > 160
            || body == null || body.trim().isEmpty() || body.length() > 1024) {
            throw new IllegalArgumentException("Invalid check-in confirmation");
        }
        Map<String, String> result = new LinkedHashMap<>();
        for (String field : new String[] {"presenceAttendance", "kind", "recipientUid", "eventId", "key", "expiresAt", "title", "body"}) {
            result.put(field, payload.get(field));
        }
        result.put("google.message_id", key);
        return Collections.unmodifiableMap(result);
    }
}
