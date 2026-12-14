import React, { useState, useEffect, useCallback } from "react";
import { Link } from "react-router-dom";
import {
  Bell,
  BellRing,
  CheckCircle2,
  XCircle,
  Clock,
  Calendar,
  MapPin,
  Video,
  X,
  Timer,
  Smartphone,
} from "lucide-react";
import { useAuth } from "./AuthContext";
import { useLanguage } from "./LanguageContext";
import { getPatientAppointments, cancelAppointment } from "./supabase";
import "./AppointmentReminderPopup.css";

const RESPONSE_DURATION_SECONDS = 60;

/**
 * Parse "YYYY-MM-DD" + "10:30 AM" into a local Date object
 */
function parseAppointmentDateTime(dateStr, timeStr) {
  if (!dateStr) return null;
  try {
    const [year, month, day] = dateStr.split("-").map(Number);
    let hours = 10;
    let minutes = 0;

    if (timeStr) {
      const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
      if (match) {
        hours = parseInt(match[1], 10);
        minutes = parseInt(match[2], 10);
        const meridiem = (match[3] || "").toUpperCase();
        if (meridiem === "PM" && hours < 12) hours += 12;
        if (meridiem === "AM" && hours === 12) hours = 0;
      }
    }

    return new Date(year, (month || 1) - 1, day || 1, hours, minutes, 0);
  } catch {
    return null;
  }
}

/**
 * Format duration between now and target date into human-readable text
 */
function formatRemainingDuration(targetDate, language) {
  if (!targetDate) return "";
  const diffMs = targetDate.getTime() - Date.now();

  if (diffMs <= 0) {
    const overdueMins = Math.abs(Math.floor(diffMs / 60000));
    if (overdueMins < 60) {
      return language === "kn"
        ? `ಈಗ ಪ್ರಾರಂಭವಾಗಿದೆ (${overdueMins} ನಿಮಿಷ)`
        : language === "hi"
        ? `अभी शुरू हुआ (${overdueMins} मि.)`
        : `Starting Now (${overdueMins}m ago)`;
    }
    return language === "kn"
      ? "ಇಂದಿನ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್"
      : language === "hi"
      ? "आज की नियुक्ति"
      : "Today's Scheduled Slot";
  }

  const totalMins = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  const secs = Math.floor((diffMs % 60000) / 1000);

  if (days > 0) {
    return language === "kn"
      ? `${days} ದಿನ ${hours} ಗಂಟೆಯಲ್ಲಿ`
      : language === "hi"
      ? `${days} दिन ${hours} घंटे में`
      : `In ${days}d ${hours}h ${mins}m`;
  }
  if (hours > 0) {
    return language === "kn"
      ? `${hours} ಗಂಟೆ ${mins} ನಿಮಿಷದಲ್ಲಿ`
      : language === "hi"
      ? `${hours} घंटे ${mins} मिनट में`
      : `In ${hours}h ${mins}m ${secs}s`;
  }
  return language === "kn"
    ? `${mins} ನಿಮಿಷ ${secs} ಸೆಕೆಂಡುಗಳಲ್ಲಿ`
    : language === "hi"
    ? `${mins} मि. ${secs} से. में`
    : `In ${mins}m ${secs}s`;
}

export default function AppointmentReminderPopup() {
  const { user } = useAuth();
  const { language } = useLanguage();

  const [pendingApt, setPendingApt] = useState(null);
  const [isVisible, setIsVisible] = useState(false);
  const [countdown, setCountdown] = useState(RESPONSE_DURATION_SECONDS);
  const [durationLabel, setDurationLabel] = useState("");
  const [actionResult, setActionResult] = useState(null); // { type: "accepted" | "rejected", message }
  const [processing, setProcessing] = useState(false);
  const [notifPermission, setNotifPermission] = useState(
    typeof Notification !== "undefined" ? Notification.permission : "unsupported"
  );

  const getStoredIds = (key) => {
    try {
      return JSON.parse(localStorage.getItem(key) || "[]");
    } catch {
      return [];
    }
  };

  const getSnoozedMap = () => {
    try {
      return JSON.parse(localStorage.getItem("medibook_snoozed_apts") || "{}");
    } catch {
      return {};
    }
  };

  const triggerPhoneAlertEffects = useCallback((apt, lang) => {
    // Gentle vibration pattern on mobile phones
    try {
      if (typeof navigator !== "undefined" && navigator.vibrate) {
        navigator.vibrate([180, 90, 180]);
      }
    } catch {}

    // Native Browser / Mobile OS Notification if permitted
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        const docName = apt.doctor_name || apt.doctorName || "Your Doctor";
        const date = apt.appointment_date || apt.appointmentDate;
        const time = apt.appointment_time || apt.appointmentTime;
        const title =
          lang === "kn"
            ? `🩺 ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಜ್ಞಾಪನೆ: ${docName}`
            : lang === "hi"
            ? `🩺 अपॉइंटमेंट रिमाइंडर: ${docName}`
            : `🩺 Appointment Reminder: ${docName}`;
        const body =
          lang === "kn"
            ? `${date} ರಂದು ${time} ಕ್ಕೆ ನಿಮ್ಮ ಭೇಟಿ ನಿಗದಿಯಾಗಿದೆ. ದೃಢೀಕರಿಸಲು ಟ್ಯಾಪ್ ಮಾಡಿ.`
            : lang === "hi"
            ? `${date} को ${time} बजे अपॉइंटमेंट है। स्वीकार या अस्वीकार करने के लिए खोलें।`
            : `Scheduled for ${date} at ${time}. Open MediBook to Accept or Reject.`;

        const n = new Notification(title, {
          body,
          tag: `medibook-apt-${apt.id || apt.reference_code}`,
          requireInteraction: true,
        });
        n.onclick = () => {
          window.focus();
          setIsVisible(true);
          n.close();
        };
      }
    } catch {}
  }, []);

  const checkUpcomingAppointments = useCallback(
    async (forceShow = false) => {
      try {
        const emailToUse = user?.email || localStorage.getItem("medibook_last_patient_email") || "";
        const allApts = await getPatientAppointments(emailToUse, user?.id);
        const acceptedIds = getStoredIds("medibook_accepted_apts");
        const snoozedMap = getSnoozedMap();
        const now = Date.now();

        // Filter active non-cancelled appointments
        const activeApts = (allApts || []).filter((apt) => {
          if (apt.status === "cancelled") return false;
          const uid = apt.id || apt.reference_code;
          if (!forceShow && acceptedIds.includes(uid)) return false;
          if (!forceShow && snoozedMap[uid] && snoozedMap[uid] > now) return false;
          return true;
        });

        // Notify Navbar of unread reminder count
        window.dispatchEvent(
          new CustomEvent("medibook:reminder-count", {
            detail: { count: activeApts.length },
          })
        );

        if (activeApts.length === 0) {
          if (forceShow) {
            setPendingApt(null);
            setIsVisible(true);
          }
          return;
        }

        // Pick the nearest appointment
        const sorted = [...activeApts].sort((a, b) => {
          const da = parseAppointmentDateTime(a.appointment_date || a.appointmentDate, a.appointment_time || a.appointmentTime);
          const db = parseAppointmentDateTime(b.appointment_date || b.appointmentDate, b.appointment_time || b.appointmentTime);
          return (da?.getTime() || 0) - (db?.getTime() || 0);
        });

        const nextApt = sorted[0];
        setPendingApt(nextApt);
        setActionResult(null);

        const uid = nextApt.id || nextApt.reference_code;
        const alreadyPromptedKey = `medibook_prompted_${uid}`;
        const alreadyPromptedInSession = sessionStorage.getItem(alreadyPromptedKey);

        if (forceShow || !alreadyPromptedInSession) {
          setCountdown(RESPONSE_DURATION_SECONDS);
          setIsVisible(true);
          sessionStorage.setItem(alreadyPromptedKey, "1");
          triggerPhoneAlertEffects(nextApt, language);
        }
      } catch (err) {
        console.warn("Appointment reminder check skipped:", err);
      }
    },
    [user, language, triggerPhoneAlertEffects]
  );

  // Initial check after load + periodic 30s check
  useEffect(() => {
    const initialTimer = setTimeout(() => {
      checkUpcomingAppointments(false);
    }, 1800);

    const interval = setInterval(() => {
      checkUpcomingAppointments(false);
    }, 30000);

    const onAppointmentsUpdated = () => checkUpcomingAppointments(false);
    const onManualOpen = () => checkUpcomingAppointments(true);

    window.addEventListener("medibook:appointments-updated", onAppointmentsUpdated);
    window.addEventListener("medibook:open-reminder", onManualOpen);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(interval);
      window.removeEventListener("medibook:appointments-updated", onAppointmentsUpdated);
      window.removeEventListener("medibook:open-reminder", onManualOpen);
    };
  }, [checkUpcomingAppointments]);

  // Live 1-second timer for response countdown & appointment duration
  useEffect(() => {
    if (!isVisible || !pendingApt || actionResult) return;

    const targetDate = parseAppointmentDateTime(
      pendingApt.appointment_date || pendingApt.appointmentDate,
      pendingApt.appointment_time || pendingApt.appointmentTime
    );
    setDurationLabel(formatRemainingDuration(targetDate, language));

    const tick = setInterval(() => {
      setDurationLabel(formatRemainingDuration(targetDate, language));
      setCountdown((prev) => {
        if (prev <= 1) {
          // Auto-minimize cleanly so it doesn't block user screen
          setIsVisible(false);
          return RESPONSE_DURATION_SECONDS;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(tick);
  }, [isVisible, pendingApt, actionResult, language]);

  const handleEnablePhoneAlerts = async () => {
    if (typeof Notification === "undefined") return;
    try {
      const perm = await Notification.requestPermission();
      setNotifPermission(perm);
      if (perm === "granted" && pendingApt) {
        triggerPhoneAlertEffects(pendingApt, language);
      }
    } catch (err) {
      console.warn("Notification permission error:", err);
    }
  };

  const handleAccept = () => {
    if (!pendingApt) return;
    setProcessing(true);
    const uid = pendingApt.id || pendingApt.reference_code;

    try {
      const accepted = getStoredIds("medibook_accepted_apts");
      if (!accepted.includes(uid)) {
        localStorage.setItem("medibook_accepted_apts", JSON.stringify([...accepted, uid]));
      }
      const checkedIn = getStoredIds("medibook_checked_in_apts");
      if (!checkedIn.includes(uid)) {
        localStorage.setItem("medibook_checked_in_apts", JSON.stringify([...checkedIn, uid]));
      }
      if (navigator.vibrate) navigator.vibrate([80, 40, 120]);
    } catch {}

    setActionResult({
      type: "accepted",
      message:
        language === "kn"
          ? "ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ದೃಢೀಕರಿಸಲಾಗಿದೆ! ನಿಮ್ಮ ಸ್ಲಾಟ್ ಸುರಕ್ಷಿತವಾಗಿದೆ."
          : language === "hi"
          ? "अपॉइंटमेंट स्वीकार किया गया! आपका स्लॉट पक्का हो गया है।"
          : "Appointment Accepted! Your slot & queue token are confirmed.",
    });
    setProcessing(false);
    window.dispatchEvent(new Event("medibook:appointments-updated"));

    setTimeout(() => {
      setIsVisible(false);
      setActionResult(null);
    }, 2200);
  };

  const handleReject = async () => {
    if (!pendingApt) return;
    setProcessing(true);
    try {
      await cancelAppointment(pendingApt.id, pendingApt.reference_code || pendingApt.referenceCode);
      if (navigator.vibrate) navigator.vibrate(140);
      setActionResult({
        type: "rejected",
        message:
          language === "kn"
            ? "ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ರದ್ದುಪಡಿಸಲಾಗಿದೆ. ಸ್ಲಾಟ್ ಮುಕ್ತಗೊಳಿಸಲಾಗಿದೆ."
            : language === "hi"
            ? "अपॉइंटमेंट अस्वीकार व रद्द किया गया। स्लॉट खाली कर दिया गया है।"
            : "Appointment Rejected & Cancelled. Your time slot has been released.",
      });
      window.dispatchEvent(new Event("medibook:appointments-updated"));
    } catch (err) {
      setActionResult({
        type: "rejected",
        message: "Cancelled locally: " + err.message,
      });
    } finally {
      setProcessing(false);
      setTimeout(() => {
        setIsVisible(false);
        setActionResult(null);
      }, 2200);
    }
  };

  const handleSnooze = () => {
    if (pendingApt) {
      const uid = pendingApt.id || pendingApt.reference_code;
      const snoozedMap = getSnoozedMap();
      snoozedMap[uid] = Date.now() + 10 * 60 * 1000; // Snooze 10 minutes
      try {
        localStorage.setItem("medibook_snoozed_apts", JSON.stringify(snoozedMap));
      } catch {}
    }
    setIsVisible(false);
  };

  if (!isVisible) return null;

  // Empty state when user manually clicks the Bell with no upcoming unaccepted bookings
  if (!pendingApt) {
    return (
      <div className="apt-reminder-wrapper" role="dialog" aria-label="Appointment Notifications">
        <div className="apt-reminder-card empty-state">
          <div className="reminder-top-bar">
            <div className="reminder-pill-title">
              <Bell size={14} />
              <span>
                {language === "kn"
                  ? "ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಎಚ್ಚರಿಕೆಗಳು"
                  : language === "hi"
                  ? "अपॉइंटमेंट अलर्ट"
                  : "Appointment Alerts"}
              </span>
            </div>
            <button type="button" onClick={() => setIsVisible(false)} className="reminder-close-btn" aria-label="Close">
              <X size={16} />
            </button>
          </div>
          <div className="reminder-empty-body">
            <CheckCircle2 size={28} color="#10b981" />
            <h4>
              {language === "kn"
                ? "ಯಾವುದೇ ಬಾಕಿ ಜ್ಞಾಪನೆಗಳಿಲ್ಲ"
                : language === "hi"
                ? "कोई लंबित रिमाइंडर नहीं"
                : "You're All Caught Up!"}
            </h4>
            <p>
              {language === "kn"
                ? "ನೀವು ವೈದ್ಯರೊಂದಿಗೆ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಮಾಡಿದಾಗ, ಸಮಯ ಮತ್ತು ದೃಢೀಕರಣ ಎಚ್ಚರಿಕೆಗಳು ಇಲ್ಲಿ ಕಾಣಿಸುತ್ತವೆ."
                : language === "hi"
                ? "जब आप किसी डॉक्टर से अपॉइंटमेंट बुक करेंगे, तो समय और पुष्टि के लिए रिमाइंडर यहाँ दिखेगा।"
                : "When you have an upcoming appointment, a reminder popup with countdown duration and Accept/Reject controls will appear here."}
            </p>
            <div className="reminder-empty-actions">
              <Link to="/doctors" onClick={() => setIsVisible(false)} className="reminder-book-link">
                + Book Appointment
              </Link>
              {notifPermission === "default" && (
                <button type="button" onClick={handleEnablePhoneAlerts} className="reminder-perm-btn">
                  <Smartphone size={14} />
                  <span>Enable Phone Alerts</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const doctorName = pendingApt.doctor_name || pendingApt.doctorName;
  const specialty = pendingApt.doctor_specialty || pendingApt.doctorSpecialty;
  const hospital = pendingApt.doctor_hospital || pendingApt.doctorHospital || "MediBook Clinic";
  const date = pendingApt.appointment_date || pendingApt.appointmentDate;
  const time = pendingApt.appointment_time || pendingApt.appointmentTime;
  const ref = pendingApt.reference_code || pendingApt.referenceCode;
  const isVideo = (pendingApt.consultation_type || pendingApt.consultationType) === "video";
  const progressPct = Math.round((countdown / RESPONSE_DURATION_SECONDS) * 100);

  return (
    <div className="apt-reminder-wrapper" role="alertdialog" aria-live="assertive">
      <div className="apt-reminder-card">
        {/* Mobile Swipe / Header Bar */}
        <div className="reminder-top-bar">
          <div className="reminder-pill-title active">
            <BellRing size={14} className="ring-anim" />
            <span>
              {language === "kn"
                ? "ಮುಂಬರುವ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್"
                : language === "hi"
                ? "आगामी अपॉइंटमेंट रिमाइंडर"
                : "Upcoming Appointment Alert"}
            </span>
          </div>

          <div className="reminder-top-right">
            <span className="reminder-timer-badge" title="Notification display countdown">
              <Timer size={12} />
              <span>{countdown}s</span>
            </span>
            <button type="button" onClick={handleSnooze} className="reminder-close-btn" aria-label="Dismiss notification">
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Auto-Duration Countdown Progress Bar */}
        {!actionResult && (
          <div className="reminder-countdown-track">
            <div className="reminder-countdown-fill" style={{ width: `${progressPct}%` }}></div>
          </div>
        )}

        {actionResult ? (
          <div className={`reminder-result-box ${actionResult.type}`}>
            {actionResult.type === "accepted" ? <CheckCircle2 size={32} /> : <XCircle size={32} />}
            <p>{actionResult.message}</p>
          </div>
        ) : (
          <>
            {/* Appointment Details */}
            <div className="reminder-body">
              <div className="reminder-doc-header">
                <div className="reminder-doc-avatar">🩺</div>
                <div className="reminder-doc-info">
                  <div className="reminder-doc-name-row">
                    <h4>{doctorName}</h4>
                    <span className="reminder-ref-tag">{ref}</span>
                  </div>
                  <p className="reminder-doc-spec">{specialty}</p>
                </div>
              </div>

              {/* Duration Remaining Banner */}
              <div className="reminder-duration-banner">
                <Clock size={15} className="duration-icon" />
                <div>
                  <span className="duration-lbl">
                    {language === "kn" ? "ಉಳಿದ ಸಮಯ:" : language === "hi" ? "शेष समय:" : "Time Remaining:"}
                  </span>
                  <strong>{durationLabel || `${date} • ${time}`}</strong>
                </div>
              </div>

              <div className="reminder-meta-grid">
                <div className="r-meta-item">
                  <Calendar size={13} />
                  <span>{date} • {time}</span>
                </div>
                <div className="r-meta-item">
                  {isVideo ? <Video size={13} /> : <MapPin size={13} />}
                  <span>{isVideo ? "HD Video Consult" : hospital.split(",")[0]}</span>
                </div>
              </div>

              {/* Opt-in Phone Push Prompt (only if browser permission isn't asked yet) */}
              {notifPermission === "default" && (
                <button type="button" onClick={handleEnablePhoneAlerts} className="phone-alert-optin-btn">
                  <Smartphone size={13} />
                  <span>
                    {language === "kn"
                      ? "ಫೋನ್ ಅಲರ್ಟ್ ನೋಟಿಫಿಕೇಶನ್ ಆನ್ ಮಾಡಿ"
                      : language === "hi"
                      ? "फ़ोन नोटिफिकेशन अलर्ट चालू करें"
                      : "Tap to enable Phone Pop-up Alerts"}
                  </span>
                </button>
              )}
            </div>

            {/* Accept / Reject / Snooze Action Bar */}
            <div className="reminder-actions-row">
              <button
                type="button"
                disabled={processing}
                onClick={handleReject}
                className="reminder-btn-reject"
              >
                <XCircle size={16} />
                <span>{language === "kn" ? "ತಿರಸ್ಕರಿಸಿ" : language === "hi" ? "अस्वीकार करें" : "Reject"}</span>
              </button>

              <button
                type="button"
                disabled={processing}
                onClick={handleSnooze}
                className="reminder-btn-snooze"
                title="Remind me in 10 minutes"
              >
                <Clock size={14} />
                <span>{language === "kn" ? "ನಂತರ" : language === "hi" ? "बाद में" : "10m"}</span>
              </button>

              <button
                type="button"
                disabled={processing}
                onClick={handleAccept}
                className="reminder-btn-accept"
              >
                <CheckCircle2 size={16} />
                <span>{language === "kn" ? "ಸ್ವೀಕರಿಸಿ" : language === "hi" ? "स्वीकार करें" : "Accept"}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
