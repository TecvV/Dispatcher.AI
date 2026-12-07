import { WebSocket } from "ws";
import { env } from "../config/env.js";
import { generateVoiceCallConversationTurn, verifyVoiceReplySafety } from "./llm.js";
import { terminateTwilioCall } from "./voiceCallService.js";
import { getVoiceCompanionProfile } from "./voiceCompanionMemoryService.js";

export function isRealtimeVoiceAgentEnabled() {
  return Boolean(
    env.twilio.enableRealtimeStream &&
      env.voiceAI.enabled &&
      env.voiceAI.deepgramApiKey &&
      env.voiceAI.elevenLabsApiKey &&
      env.voiceAI.elevenLabsVoiceId
  );
}

export class RealtimeVoiceAgentSession {
  constructor({ relayCall, twilioWs, streamSid, userName, contactName, onUpdate, onClose }) {
    this.relayCall = relayCall;
    this.twilioWs = twilioWs;
    this.streamSid = streamSid;
    this.userName = userName;
    this.contactName = contactName;
    this.onUpdate = onUpdate;
    this.onClose = onClose;
    this.deepgramWs = null;
    this.turns = [];
    this.turnCount = 0;
    this.closed = false;
    this.processingTranscript = false;
    this.aiMode = Boolean(relayCall?.aiMode);
    this.language = String(relayCall?.language || "en-IN");
    this.companionProfile = null;
    this.role = String(relayCall?.aiRole || "supportive_companion");
  }

  async start() {
    console.log(`[VOICE-RT] session start relayCallId=${this.relayCall?._id || "unknown"} streamSid=${this.streamSid || "pending"}`);
    if (this.aiMode) {
      try {
        this.companionProfile = await getVoiceCompanionProfile(this.relayCall?.userId, this.role);
      } catch (err) {
        console.warn("[VOICE-RT] failed to load companion profile", err?.message || err);
      }
    }
    this.deepgramWs = new WebSocket(env.voiceAI.deepgramWsUrl, {
      headers: {
        Authorization: `Token ${env.voiceAI.deepgramApiKey}`
      }
    });

    this.deepgramWs.on("open", async () => {
      console.log(`[VOICE-RT] deepgram connected relayCallId=${this.relayCall?._id || "unknown"}`);
      const isHindi = this.language.startsWith("hi");
      const hiCompanionGreeting = "नमस्ते, आप Dispatcher A I वॉइस कम्पैनियन से जुड़े हैं। आप हिंदी या English में बात कर सकते हैं। कृपया बोलना शुरू करें।";
      const hiRelayGreeting = "नमस्ते। यह Dispatcher A I की स्वचालित वॉइस कॉल है।";
      const hiSpeakNow = "आप अब बोल सकते हैं।";
      const greeting = this.aiMode
        ? (isHindi
            ? hiCompanionGreeting
            : "Hello, you are connected to the Dispatcher A I voice companion. You can speak in English or Hindi. Please start speaking.")
        : (isHindi
            ? `${hiRelayGreeting} ${String(this.relayCall.message || "").replace(/Note:\s*This is an auto-generated[^.]*\.\s*/gi, "").replace(/यह\s*Wellness Bot[^.]*\.\s*/gi, "").trim()} ${hiSpeakNow}`.trim()
            : `Hello. This is an automated call relay from Dispatcher A I. ${String(this.relayCall.message || "").replace(/Note:\s*This is an auto-generated[^.]*\.\s*/gi, "").replace(/यह\s*Wellness Bot[^.]*\.\s*/gi, "").trim()} You can speak now.`.trim());
      await this.speak(greeting);
    });

    this.deepgramWs.on("message", async (raw) => {
      if (this.closed) return;
      let payload = null;
      try {
        payload = JSON.parse(String(raw || ""));
      } catch {
        payload = null;
      }
      if (!payload || payload.type !== "Results") return;
      const alt = payload.channel?.alternatives?.[0];
      const transcript = String(alt?.transcript || "").trim();
      const isFinal = Boolean(payload.is_final);
      if (!transcript || !isFinal) return;
      console.log(`[VOICE-RT] transcript relayCallId=${this.relayCall?._id || "unknown"} text="${transcript.slice(0, 140)}"`);
      await this.handleTranscript(transcript);
    });

    this.deepgramWs.on("close", () => {
      console.log(`[VOICE-RT] deepgram disconnected relayCallId=${this.relayCall?._id || "unknown"}`);
      this.deepgramWs = null;
    });
  }

  ingestAudioBase64(base64Payload) {
    if (this.closed || !this.deepgramWs || this.deepgramWs.readyState !== 1) return;
    try {
      const audio = Buffer.from(String(base64Payload || ""), "base64");
      if (!audio.length) return;
      this.deepgramWs.send(audio);
    } catch {
      // ignore malformed media frame
    }
  }

  async handleTranscript(transcript) {
    if (this.closed || this.processingTranscript) return;
    this.processingTranscript = true;
    try {
      const decision = await generateVoiceCallConversationTurn({
        relayMessage: this.relayCall.message,
        callerUtterance: transcript,
        recentTurns: this.turns,
        userName: this.userName,
        contactName: this.contactName,
        aiMode: this.aiMode,
        language: this.language,
        companionProfile: this.companionProfile,
        crisisMode: !this.aiMode,
        crisisLocation: this.relayCall.message,
        role: this.role
      });
      const draftReply = String(decision?.reply || "").trim() || "I heard you. Please continue if needed.";
      const verified = await verifyVoiceReplySafety({
        draftReply,
        relayMessage: this.relayCall.message,
        callerUtterance: transcript,
        userName: this.userName,
        contactName: this.contactName,
        aiMode: this.aiMode,
        language: this.language
      });
      const reply = String(verified?.safeReply || draftReply).trim() || "I heard you. Please continue if needed.";
      const endCall = Boolean(decision?.endCall);
      console.log(
        `[VOICE-RT] llm reply relayCallId=${this.relayCall?._id || "unknown"} endCall=${endCall} adjusted=${Boolean(
          verified?.isAdjusted
        )} text="${reply.slice(0, 140)}"`
      );

      this.turns.push(
        { role: "caller", text: transcript, at: new Date() },
        { role: "assistant", text: reply, at: new Date() }
      );
      this.turns = this.turns.slice(-40);
      this.turnCount += 1;
      await this.onUpdate?.({
        turnCount: this.turnCount,
        turns: this.turns,
        lastSpeech: transcript,
        status: endCall ? "completed" : "in_progress"
      });

      await this.speak(reply);
      if (endCall || this.turnCount >= 8) {
        console.log(`[VOICE-RT] ending call relayCallId=${this.relayCall?._id || "unknown"} reason=${endCall ? "semantic_end" : "max_turns"}`);
        await terminateTwilioCall(this.relayCall.callSid);
        this.close();
      }
    } finally {
      this.processingTranscript = false;
    }
  }

  async speak(text) {
    if (this.closed || !this.twilioWs || this.twilioWs.readyState !== 1) return;
    const audioUlaw = await synthesizeUlawAudio(text, this.role);
    if (!audioUlaw) {
      console.log(`[VOICE-RT] tts empty relayCallId=${this.relayCall?._id || "unknown"}`);
      return;
    }
    console.log(`[VOICE-RT] tts send relayCallId=${this.relayCall?._id || "unknown"} bytes=${audioUlaw.length}`);
    this.twilioWs.send(
      JSON.stringify({
        event: "media",
        streamSid: this.streamSid,
        media: { payload: audioUlaw.toString("base64") }
      })
    );
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    console.log(`[VOICE-RT] session close relayCallId=${this.relayCall?._id || "unknown"}`);
    try {
      if (this.deepgramWs && this.deepgramWs.readyState === 1) this.deepgramWs.close();
    } catch {
      // ignore
    }
    this.onClose?.();
  }
}

function roleVoiceSettings(role = "supportive_companion") {
  const key = String(role || "supportive_companion").trim().toLowerCase();
  const defaults = { stability: 0.5, similarity_boost: 0.75, style: 0.2, speaker_boost: true };
  const map = {
    supportive_companion: { stability: 0.55, similarity_boost: 0.8, style: 0.2, speaker_boost: true },
    education_tutor: { stability: 0.5, similarity_boost: 0.78, style: 0.3, speaker_boost: true },
    career_coach: { stability: 0.4, similarity_boost: 0.8, style: 0.25, speaker_boost: true },
    confidence_builder: { stability: 0.3, similarity_boost: 0.8, style: 0.55, speaker_boost: true },
    neutral_assistant: { stability: 0.6, similarity_boost: 0.7, style: 0.1, speaker_boost: false },
    decision_clarifier: { stability: 0.5, similarity_boost: 0.75, style: 0.2, speaker_boost: true },
    accountability_partner: { stability: 0.35, similarity_boost: 0.78, style: 0.4, speaker_boost: true },
    conflict_coach: { stability: 0.55, similarity_boost: 0.72, style: 0.15, speaker_boost: true },
    mindful_guide: { stability: 0.7, similarity_boost: 0.65, style: 0.05, speaker_boost: false },
    motivational_spark: { stability: 0.25, similarity_boost: 0.8, style: 0.65, speaker_boost: true },
    travel_guide: { stability: 0.45, similarity_boost: 0.78, style: 0.3, speaker_boost: true },
    gf_bf: { stability: 0.4, similarity_boost: 0.9, style: 0.45, speaker_boost: true }
  };
  return { ...defaults, ...(map[key] || {}) };
}

function roleVoiceId(role = "supportive_companion") {
  const normalized = String(role || "supportive_companion").trim().toLowerCase() === "study_buddy"
    ? "education_tutor"
    : String(role || "supportive_companion").trim().toLowerCase();
  const key = normalized.toUpperCase();
  const envKey = `ELEVENLABS_VOICE_ID_${key}`;
  const override = process.env[envKey];
  if (override && String(override).trim()) return String(override).trim();
  return env.voiceAI.elevenLabsVoiceId;
}

async function synthesizeUlawAudio(text, role = "supportive_companion") {
  const input = String(text || "").trim();
  if (!input) return null;
  const voiceId = roleVoiceId(role);
  console.log(`[VOICE-RT] role=${String(role)} voiceId=${voiceId}`);
  const endpoint = `${env.voiceAI.elevenLabsBaseUrl}/text-to-speech/${encodeURIComponent(
    voiceId
  )}?output_format=ulaw_8000`;
  const settings = roleVoiceSettings(role);

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "xi-api-key": env.voiceAI.elevenLabsApiKey,
      "Content-Type": "application/json",
      Accept: "audio/basic"
    },
    body: JSON.stringify({
      text: input,
      model_id: env.voiceAI.elevenLabsModelId,
      voice_settings: settings
    })
  });
  if (!res.ok) {
    console.log(`[VOICE-RT] tts request failed status=${res.status}`);
    return null;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.length ? buf : null;
}
