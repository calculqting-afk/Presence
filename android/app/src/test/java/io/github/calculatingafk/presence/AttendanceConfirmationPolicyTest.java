package io.github.calculatingafk.presence;

import org.junit.Test;
import static org.junit.Assert.*;
import java.util.HashMap;
import java.util.Map;

public class AttendanceConfirmationPolicyTest {
    private Map<String, String> receipt() {
        Map<String, String> value = new HashMap<>();
        value.put("presenceAttendance", "true"); value.put("kind", "checkin-confirmed");
        value.put("recipientUid", "student"); value.put("eventId", "event");
        value.put("key", "student_event_in"); value.put("expiresAt", "2000");
        value.put("title", "Attendance confirmed"); value.put("body", "Check-in recorded. Status: Present.");
        value.put("method", "student_button"); return value;
    }
    @Test public void validReceiptPreservesTheExistingPushTapContract() {
        Map<String, String> value = AttendanceConfirmationPolicy.validate(receipt(), 1000);
        assertEquals("student_event_in", value.get("google.message_id"));
        assertEquals("student", value.get("recipientUid"));
        assertEquals("event", value.get("eventId"));
        assertEquals("checkin-confirmed", value.get("kind"));
    }
    @Test public void rejectsReminderAndExpiredOrMalformedReceipts() {
        for (String[] change : new String[][] {{"kind","checkin-open"},{"expiresAt","1000"},{"expiresAt","not-a-time"},{"eventId","other"},{"recipientUid","other"},{"key","unrelated"},{"presenceAttendance","false"}}) {
            Map<String,String> value=receipt(); value.put(change[0],change[1]);
            try { AttendanceConfirmationPolicy.validate(value,1000); fail("Accepted malformed receipt: "+change[0]); } catch (IllegalArgumentException expected) {}
        }
    }
    @Test public void oversizedContentCannotReachTheAndroidNotificationBuilder() {
        Map<String,String> value=receipt(); value.put("body", "x".repeat(1025));
        try { AttendanceConfirmationPolicy.validate(value,1000); fail("Accepted oversized content"); } catch (IllegalArgumentException expected) {}
    }
}
