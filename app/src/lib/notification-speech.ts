export type NotificationSpeechContent = {
  title: string;
  body: string;
  eventType?: string;
};

function englishNotificationText(content: NotificationSpeechContent): string {
  if (content.eventType === "waiter_call") {
    const point = content.body.match(/at ([^.]+?) has called/)?.[1];
    const note = content.body.match(/Note:\s*(.+?)\.?\s*$/)?.[1];
    return point
      ? `${point}, a guest has called for a waiter.${note ? ` Guest note: ${note}.` : ""}`
      : "A guest has called for a waiter.";
  }
  if (content.eventType === "bill_request") {
    const point = content.body.match(/at ([^.]+?) has requested/)?.[1];
    return point
      ? `${point}, a guest has requested the bill.`
      : "A guest has requested the bill.";
  }

  const prefixes: Record<string, string> = {
    new_order: "A new order has arrived.",
    order_ready: "The order is ready.",
    order_delay: "The order is delayed.",
    bill_request: "A guest has requested the bill.",
    cleaning_request: "A new cleaning or service request has arrived.",
    maintenance_request: "A new maintenance request has arrived.",
    new_reservation: "A new table reservation request has arrived.",
    complaint: "A new complaint has arrived.",
    payment_confirmation: "Payment has been confirmed.",
    shift_handover: "A new shift handover request has arrived.",
  };
  return `${prefixes[content.eventType ?? ""] ?? "A new notification has arrived."} ${content.body}`.replace(/\s+/g, " ").trim();
}

function selectEnglishVoice(): SpeechSynthesisVoice | null {
  const voices = speechSynthesis.getVoices();
  return voices.find((voice) => voice.lang.toLowerCase().replace("_", "-") === "en-in")
    ?? voices.find((voice) => voice.lang.toLowerCase().startsWith("en"))
    ?? voices.find((voice) => voice.default)
    ?? voices[0]
    ?? null;
}

export function speakNotification(content: NotificationSpeechContent): boolean {
  if (typeof window === "undefined" || typeof speechSynthesis === "undefined" || typeof SpeechSynthesisUtterance === "undefined") {
    return false;
  }

  const voice = selectEnglishVoice();
  const text = englishNotificationText(content);
  if (!text) return false;

  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = voice?.lang ?? "en-IN";
  if (voice) utterance.voice = voice;
  utterance.rate = 0.92;
  utterance.pitch = 1;
  utterance.onerror = (event) => {
    console.error("Voice notification failed", { error: event.error });
  };
  speechSynthesis.resume();
  try {
    speechSynthesis.speak(utterance);
  } catch (error) {
    console.error("Voice notification failed", error);
    return false;
  }
  return true;
}
