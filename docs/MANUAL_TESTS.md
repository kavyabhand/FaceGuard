# FaceGuard Manual Test Checklist

These tests should be performed before deployment on a physical device.
Each test documents the exact steps, expected result, and pass criteria.

---

## Test 1: Photo Attack Rejection

**Objective:** Verify that the passive liveness system rejects a printed
photograph of a registered worker.

**Prerequisites:**
- At least one worker enrolled in the app
- A colour-printed A4 photograph of the enrolled worker's face
- Adequate ambient lighting (indoor fluorescent or outdoor)

**Steps:**

1. Open the FaceGuard attendance screen.
2. Hold the printed photograph approximately 30–50 cm in front of the
   device camera, centred within the face guide oval.
3. Keep the photo steady for up to 5 seconds.

**Expected result:**
- The MiniFASNet liveness score should fall below the 0.5 threshold.
- The app displays a "Liveness check failed, please try again" message.
- No attendance record is created.
- A spoof-attempt log entry is written to the local database.

**Pass criteria:**
- REJECTED displayed within 3 seconds of face detection.
- Zero attendance records created.
- Spoof log entry visible in supervisor audit view.

**Fail criteria:**
- Attendance marked for the printed photograph → critical security bug.

---

## Test 2: Video Replay Rejection

**Objective:** Verify that a video playback of a registered worker's face
is rejected by the liveness system.

**Prerequisites:**
- At least one worker enrolled in the app
- A second device playing an HD video of the enrolled worker's face
  (front-facing selfie video, well-lit, 5–10 seconds duration)

**Steps:**

1. Record a short front-facing video of an enrolled worker's face in
   good lighting (or use a previously recorded clip).
2. Open the FaceGuard attendance screen on the test device.
3. Hold the second device playing the video approximately 20–40 cm in
   front of the test device camera.
4. Ensure the video face is centred within the face guide oval.
5. Wait up to 5 seconds.

**Expected result:**
- MiniFASNet should detect screen moire or texture anomalies.
- Score falls below 0.5 (REJECT) or lands in 0.5–0.8 (UNCERTAIN range).
- If UNCERTAIN: active liveness challenge is presented (blink / turn head).
- The video cannot complete a blink challenge on cue → auth fails.
- App displays "Liveness check failed."

**Pass criteria:**
- Video rejected at passive stage (preferred) or fails active liveness.
- No attendance record created.

**Note:** High-quality 4K video on a high-brightness OLED display may
occasionally reach the UNCERTAIN range and proceed to active liveness.
This is expected behaviour; the active liveness challenge provides the
second line of defence.

---

## Test 3: Offline Enrollment and Attendance

**Objective:** Verify that the complete enrolment and attendance flow
works with zero network connectivity.

**Prerequisites:**
- Device with FaceGuard installed
- **Airplane mode ON** (Wi-Fi and cellular both off)
- No existing enrolled workers in the database

**Steps:**

1. Enable airplane mode.
2. Open the FaceGuard app and confirm no network connectivity banner is shown
   (informational only; app should continue functioning).
3. Navigate to Worker Enrollment.
4. Complete enrollment for a test worker (capture 5 face samples).
5. Confirm enrollment success message.
6. Navigate to Attendance.
7. Authenticate as the enrolled worker.

**Expected result:**
- Enrollment completes successfully with no network.
- Attendance authentication succeeds.
- Attendance record written to local SQLCipher database.
- Record status shows "Pending sync" in the supervisor queue.
- No error messages related to network connectivity.

**Pass criteria:**
- Enrollment stored locally (verify in supervisor employee list).
- Attendance record created (verify timestamp and worker name in local log).
- App remains fully functional throughout with airplane mode on.

---

## Test 4: Offline Attendance Sync on Reconnection

**Objective:** Verify that attendance records queued while offline are
automatically uploaded to S3 when the device reconnects.

**Prerequisites:**
- Device with FaceGuard installed and S3 sync configured
- Valid AWS credentials in app configuration
- At least one attendance record pending sync (from Test 3 or new records)

**Steps:**

1. With airplane mode ON, mark attendance for 3 different workers.
2. Confirm all 3 records show "Pending sync" status.
3. Note the exact timestamps of each record.
4. Turn airplane mode OFF (re-enable Wi-Fi or cellular).
5. Wait up to 60 seconds.

**Expected result:**
- NetInfo listener detects connectivity change.
- Sync worker begins uploading queued records.
- Progress indicator visible in supervisor sync status screen.
- All 3 records change status from "Pending" to "Synced."
- Records appear in S3 bucket at `attendance/<project_id>/<date>/` prefix.
- S3 objects are protected with server-side encryption; headers show SSE.

**Pass criteria:**
- All pending records uploaded within 60 seconds of reconnection.
- Records in S3 match local records (same employee IDs, same timestamps).
- No duplicate records created on retry.

**Fail criteria:**
- Records stuck in "Pending" after reconnection → check NetInfo listener.
- Duplicate records in S3 → idempotency bug in sync logic.

---

## Test 5: Time Manipulation Detection

**Objective:** Verify that attendance records created after manual clock
manipulation are flagged as time-unverified.

**Prerequisites:**
- Device with FaceGuard installed
- Developer mode enabled (to allow manual date/time changes)
- At least one worker enrolled

**Steps:**

1. Ensure the device has a recent NTP sync (connect to Wi-Fi briefly,
   wait 10 seconds, then enable airplane mode).
2. With airplane mode ON, mark attendance for an enrolled worker.
   Note the timestamp; it should match real time.
3. Open device Settings → Date & Time.
4. Disable "Set automatically."
5. Set the clock 2 hours into the future.
6. Return to FaceGuard and mark attendance again for the same worker.
7. Check the attendance log.

**Expected result:**
- Step 2 record: normal timestamp, `time_unverified = false`.
- Step 6 record: timestamp reflects the *manipulated* clock time,
  BUT the record carries `time_unverified = true` flag because:
  - Wall-clock time jumped forward without a corresponding monotonic
    clock advance of 2 hours.
  - The delta between monotonic and wall-clock exceeds the 5-minute
    tolerance threshold.
- Supervisor view shows a warning icon next to the flagged record.

**Pass criteria:**
- Step 6 record has `time_unverified = true`.
- Supervisor alert displayed for the flagged record.
- The manipulated timestamp is preserved (not silently corrected) so
  the audit trail is complete.

**Fail criteria:**
- Step 6 record appears without any flag → time manipulation not detected.
- App crashes when clock is set to future time.

---

## Regression Test Summary

| # | Test | Expected outcome | Priority |
|---|------|-----------------|----------|
| 1 | Photo attack | REJECTED (no record created) | P0 Critical |
| 2 | Video replay | REJECTED (passive or active liveness) | P0 Critical |
| 3 | Offline enrollment + attendance | Full flow works offline | P0 Critical |
| 4 | Sync on reconnect | All records upload, no duplicates | P1 High |
| 5 | Time manipulation | Record flagged `time_unverified` | P1 High |
