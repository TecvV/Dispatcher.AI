import { Router } from "express";
import fs from "fs";
import path from "path";
import { VoiceRelayCall } from "../models/VoiceRelayCall.js";
import {
  buildVoiceRelayAwaitSpeechTwiml,
  buildVoiceRelayGoodbyeTwiml,
  buildInboundChoiceTwiml,
  buildInboundLanguageTwiml,
  buildInboundDialTwiml,
  buildVoiceRelayRepeatTwiml,
  buildVoiceRelayTurnTwiml,
  buildVoiceRelayTwiml,
  buildVoiceStreamUrl,
  createVoiceRelayToken,
  startTwilioVoiceCall
} from "../services/voiceCallService.js";
import { generateVoiceCallConversationTurn, verifyVoiceReplySafety } from "../services/llm.js";
import { Contact } from "../models/Contact.js";
import { VoiceGapTicket } from "../models/VoiceGapTicket.js";
import { User } from "../models/User.js";
import { isRealtimeVoiceAgentEnabled } from "../services/realtimeVoiceAgent.js";
import { env } from "../config/env.js";
import { maybeExtractVoiceCallIntelligence, normalizeCallStatus } from "../services/voiceIntelligenceService.js";
import { getVoiceCompanionProfile } from "../services/voiceCompanionMemoryService.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
const MAX_VOICE_TURNS = 8;
const inboundLogPath = path.join(process.cwd(), "voice-inbound.log");

function logInboundLine(line) {
  try {
    fs.appendFileSync(inboundLogPath, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // ignore logging failures
  }
}

function getPublicBaseUrl(req) {
  const envBase = String(env.twilio.webhookBaseUrl || "").replace(/\/$/, "");
  if (envBase) return envBase;
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  if (!host) return "";
  return `${proto}://${host}`;
}

function getSpeechText(req) {
  return String(req.body?.SpeechResult || req.body?.UnstableSpeechResult || "").trim();
}

function resolveTwilioVoice({ aiMode, role, gender }) {
  const roleKey = String(role || "").trim().toLowerCase();
  const genderKey = String(gender || "unspecified").trim().toLowerCase();
  if (aiMode && roleKey === "gf_bf") {
    if (genderKey === "female") return "Polly.Amit"; // BF voice (male, hi-IN)
    return "Polly.Aditi"; // GF voice (female, hi-IN)
  }
  // Default: female professional voice for all other roles and dispatch console
  return "Polly.Raveena";
}

async function maybeCreateInternalVoiceGap({ relayCall, contact, callerQuestion, replyText, userName }) {
  const fallbackPrefix = "i don't know about this, however i'll confirm it once with";
  const normalizedReply = String(replyText || "").trim().toLowerCase();
  if (!normalizedReply.startsWith(fallbackPrefix)) return;

  const question = String(callerQuestion || "").trim();
  if (!question) return;

  const existing = await VoiceGapTicket.findOne({
    userId: relayCall.userId,
    contactId: relayCall.contactId || null,
    status: "open",
    question
  }).lean();
  if (existing) return;

  await VoiceGapTicket.create({
    userId: relayCall.userId,
    contactId: relayCall.contactId || null,
    question,
    status: "open",
    callbackRequested: false,
    metadata: {
      source: "internal_voice_agent",
      relayCallId: String(relayCall._id || ""),
      contactName: String(contact?.name || ""),
      userName: String(userName || "the user"),
      detectedAt: new Date().toISOString()
    }
  });
}

router.post("/twiml/:relayCallId", async (req, res, next) => {
  try {
    const { relayCallId } = req.params;
    const token = String(req.query.t || "");
    const relayCall = await VoiceRelayCall.findById(relayCallId).lean();
    if (!relayCall || !token || token !== relayCall.token) {
      res.status(403).type("text/xml").send(buildVoiceRelayGoodbyeTwiml());
      return;
    }
    const user = await User.findById(relayCall.userId).lean();
    const voiceOverride = resolveTwilioVoice({
      aiMode: Boolean(relayCall.aiMode),
      role: relayCall.aiRole,
      gender: user?.preferences?.voiceCompanionGender
    });
    const locationLine = relayCall?.language?.startsWith("hi")
      ? "यदि आप उपयोगकर्ता के स्थान के बारे में पूछना चाहते हैं, तो अभी पूछें।"
      : "If you need the user's location, please ask now.";
    const actionUrl = `/api/voice/turn/${relayCallId}?t=${encodeURIComponent(token)}`;
    const streamUrl = buildVoiceStreamUrl({ relayCallId, token });
    await VoiceRelayCall.findByIdAndUpdate(relayCallId, {
      $set: { status: "ringing" },
      $push: {
        statusTimeline: { status: "ringing", source: "twiml", details: "Twilio requested TwiML.", at: new Date() }
      }
    });
    res.type("text/xml").send(
      buildVoiceRelayTwiml({
        message: relayCall.message,
        gatherActionUrl: actionUrl,
        streamUrl,
        relayCallId,
        token,
        aiMode: Boolean(relayCall.aiMode),
        voiceLanguage: relayCall.language || "",
        bidirectionalStream: false,
        crisisLocation: locationLine,
        voiceOverride
      })
    );
  } catch (err) {
    next(err);
  }
});

router.all("/inbound", async (req, res) => {
  logInboundLine("hit /inbound");
  const base = getPublicBaseUrl(req);
  const actionUrl = base ? `${base}/api/voice/inbound/language` : `/api/voice/inbound/language`;
  res.type("text/xml").send(buildInboundLanguageTwiml({ actionUrl, voiceLanguage: "en-IN", voiceOverride: "Polly.Raveena" }));
});

router.all("/inbound/language", async (req, res) => {
  logInboundLine(`hit /inbound/language digits=${req.body?.Digits || ""}`);
  const digit = String(req.body?.Digits || "").trim();
  const lang = digit === "2" ? "hi-IN" : "en-IN";
  const user = await User.findOne({ phone: { $ne: "" } }).sort({ updatedAt: -1, createdAt: -1 }).lean();
  const userName = String(user?.name || "the user");
  const voiceOverride = resolveTwilioVoice({
    aiMode: true,
    role: user?.preferences?.voiceCompanionRole,
    gender: user?.preferences?.voiceCompanionGender
  });
  const base = getPublicBaseUrl(req);
  const actionUrl = base
    ? `${base}/api/voice/inbound/choice?lang=${encodeURIComponent(lang)}`
    : `/api/voice/inbound/choice?lang=${encodeURIComponent(lang)}`;
  res.type("text/xml").send(buildInboundChoiceTwiml({ actionUrl, voiceLanguage: lang, userName, voiceOverride }));
});

router.all("/inbound/choice", async (req, res) => {
  logInboundLine(`hit /inbound/choice digits=${req.body?.Digits || ""} lang=${req.query?.lang || ""}`);
  const digit = String(req.body?.Digits || "").trim();
  const lang = String(req.query?.lang || "en-IN");
  const user = await User.findOne({ phone: { $ne: "" } }).sort({ updatedAt: -1, createdAt: -1 }).lean();
  const userName = String(user?.name || "the user");
  const phone = String(user?.phone || "").trim();
  const role = String(user?.preferences?.voiceCompanionRole || "supportive_companion");
  const voiceOverride = resolveTwilioVoice({
    aiMode: true,
    role,
    gender: user?.preferences?.voiceCompanionGender
  });
  if (digit === "1") {
    const base = getPublicBaseUrl(req);
    const voiceParam = encodeURIComponent(voiceOverride || "");
    const aiTurnUrl = base
      ? `${base}/api/voice/inbound/ai-turn?lang=${encodeURIComponent(lang)}&role=${encodeURIComponent(role)}&voice=${voiceParam}`
      : `/api/voice/inbound/ai-turn?lang=${encodeURIComponent(lang)}&role=${encodeURIComponent(role)}&voice=${voiceParam}`;
      res.type("text/xml").send(
        buildVoiceRelayTwiml({
          message: `You are now connected to ${userName}'s AI assistant. Please speak after the beep.`,
          gatherActionUrl: aiTurnUrl,
          streamUrl: "",
          relayCallId: "",
          token: "",
          aiMode: true,
          voiceLanguage: lang,
          bidirectionalStream: false,
          voiceOverride
        })
      );
      return;
    }
  if (digit === "2") {
    if (!phone) {
      res.type("text/xml").send(buildVoiceRelayGoodbyeTwiml({ goodbyeText: "No phone number is configured. Goodbye." }));
      return;
    }
    res.type("text/xml").send(buildInboundDialTwiml({ phone, voiceLanguage: lang, voiceOverride: "Polly.Raveena" }));
    return;
  }
  res.type("text/xml").send(buildVoiceRelayGoodbyeTwiml({ goodbyeText: "No valid option selected. Goodbye." }));
});

router.post("/inbound/ai-turn", async (req, res) => {
  const speech = getSpeechText(req);
  const lang = String(req.query?.lang || "en-IN");
  const role = String(req.query?.role || "supportive_companion");
  const voiceOverride = String(req.query?.voice || "").trim();
  if (!speech) {
    res.type("text/xml").send(buildVoiceRelayGoodbyeTwiml({ goodbyeText: "No speech received. Goodbye.", voiceLanguage: lang, voiceOverride }));
    return;
  }
  const turnDecision = await generateVoiceCallConversationTurn({
    relayMessage: "",
    callerUtterance: speech,
    recentTurns: [],
    userName: "",
    contactName: "Caller",
    aiMode: true,
    language: lang,
    role
  });
  const draftReply = String(turnDecision?.reply || "").trim();
    const verified = await verifyVoiceReplySafety({
      draftReply,
      relayMessage: relayCall.message,
      callerUtterance: speech,
      userName: user?.name || "",
      contactName: contact?.name || "",
      aiMode: Boolean(relayCall.aiMode),
      language: relayCall.language || "en-IN"
    });
    const reply = String(verified?.safeReply || draftReply).trim();
    const shouldEnd = Boolean(turnDecision?.endCall);
  if (shouldEnd) {
    res.type("text/xml").send(buildVoiceRelayGoodbyeTwiml({ goodbyeText: reply || "Goodbye.", voiceLanguage: lang, voiceOverride }));
    return;
  }
  const base = getPublicBaseUrl(req);
  const nextActionUrl = base
    ? `${base}/api/voice/inbound/ai-turn?lang=${encodeURIComponent(lang)}&role=${encodeURIComponent(role)}&voice=${encodeURIComponent(
        voiceOverride
      )}`
    : `/api/voice/inbound/ai-turn?lang=${encodeURIComponent(lang)}&role=${encodeURIComponent(role)}&voice=${encodeURIComponent(
        voiceOverride
      )}`;
  res.type("text/xml").send(
    buildVoiceRelayTurnTwiml({
      reply,
      gatherActionUrl: nextActionUrl,
      voiceLanguage: lang,
      aiMode: true,
      voiceOverride
    })
  );
});

router.post("/turn/:relayCallId", async (req, res, next) => {
  try {
    const { relayCallId } = req.params;
    const token = String(req.query.t || "");
    const relayCall = await VoiceRelayCall.findById(relayCallId);
    if (!relayCall || !token || token !== relayCall.token) {
      res.status(403).type("text/xml").send(buildVoiceRelayGoodbyeTwiml());
      return;
    }
    const user = await User.findById(relayCall.userId).lean();
    const voiceOverride = resolveTwilioVoice({
      aiMode: Boolean(relayCall.aiMode),
      role: relayCall.aiRole,
      gender: user?.preferences?.voiceCompanionGender
    });

    const digits = String(req.body?.Digits || "");
    const speech = getSpeechText(req);
    relayCall.lastDigits = digits;
    relayCall.lastSpeech = speech;
    if (String(relayCall.status || "") !== "in_progress") {
      relayCall.status = "in_progress";
      relayCall.statusTimeline = Array.isArray(relayCall.statusTimeline) ? relayCall.statusTimeline : [];
      relayCall.statusTimeline.push({
        status: "in_progress",
        source: "turn",
        details: "Contact started talking.",
        at: new Date()
      });
    }
    await relayCall.save();

    if (digits.includes("2")) {
      const actionUrl = `/api/voice/turn/${relayCallId}?t=${encodeURIComponent(token)}`;
      res.type("text/xml").send(
        buildVoiceRelayRepeatTwiml({
          message: relayCall.message,
          gatherActionUrl: actionUrl,
          voiceLanguage: relayCall.language || "",
          voiceOverride
        })
      );
      return;
    }

    // Twilio trial/anti-robocall screening can require "press any key to accept".
    // If we receive non-control DTMF without speech, keep call alive and prompt to speak.
    if (!speech && digits && !digits.includes("2")) {
      const actionUrl = `/api/voice/turn/${relayCallId}?t=${encodeURIComponent(token)}`;
      res.type("text/xml").send(
        buildVoiceRelayAwaitSpeechTwiml({
          gatherActionUrl: actionUrl,
          voiceLanguage: relayCall.language || "",
          aiMode: Boolean(relayCall.aiMode),
          voiceOverride
        })
      );
      return;
    }

    if (!speech) {
      await VoiceRelayCall.findByIdAndUpdate(relayCallId, {
        $set: { status: "completed", terminalStatus: "completed" },
        $push: {
          statusTimeline: { status: "completed", source: "turn", details: "No speech received. Call closed.", at: new Date() }
        }
      });
      await maybeExtractVoiceCallIntelligence(relayCallId);
      res
        .type("text/xml")
        .send(buildVoiceRelayGoodbyeTwiml({ goodbyeText: "No speech received. Goodbye.", voiceLanguage: relayCall.language || "", voiceOverride }));
      return;
    }

    const contact = await Contact.findById(relayCall.contactId).lean();
    const priorTurns = Array.isArray(relayCall.turns) ? relayCall.turns : [];
    const turnCount = Number(relayCall.turnCount || 0);
    const companionProfile = relayCall.aiMode
      ? await getVoiceCompanionProfile(relayCall.userId, relayCall.aiRole || "supportive_companion")
      : null;
    const turnDecision = await generateVoiceCallConversationTurn({
      relayMessage: relayCall.message,
      callerUtterance: speech,
      recentTurns: priorTurns,
      userName: user?.name || "",
      contactName: contact?.name || "",
      aiMode: Boolean(relayCall.aiMode),
      language: relayCall.language || "en-IN",
      companionProfile,
      crisisMode: !relayCall.aiMode,
      crisisLocation: relayCall.message,
      role: relayCall.aiRole || user?.preferences?.voiceCompanionRole || "supportive_companion"
    });
    const draftReply = String(turnDecision?.reply || "").trim();
    const verified = await verifyVoiceReplySafety({
      draftReply,
      relayMessage: relayCall.message,
      callerUtterance: speech,
      userName: user?.name || "",
      contactName: contact?.name || "",
      aiMode: Boolean(relayCall.aiMode),
      language: relayCall.language || "en-IN"
    });
    const reply = String(verified?.safeReply || draftReply).trim();
    const shouldEnd = Boolean(turnDecision?.endCall);

    const updateDoc = {
      $set: {
        turnCount: turnCount + 1,
        status: shouldEnd || turnCount + 1 >= MAX_VOICE_TURNS ? "completed" : "in_progress",
        terminalStatus: shouldEnd || turnCount + 1 >= MAX_VOICE_TURNS ? "completed" : String(relayCall.terminalStatus || "")
      },
      $push: {
        turns: {
          $each: [
            { role: "caller", text: speech, at: new Date() },
            { role: "assistant", text: reply, at: new Date() }
          ],
          $slice: -40
        }
      }
    };
    if (shouldEnd || turnCount + 1 >= MAX_VOICE_TURNS) {
      updateDoc.$push.statusTimeline = {
        status: "completed",
        source: "turn",
        details: "Conversation ended.",
        at: new Date()
      };
    }
    await VoiceRelayCall.findByIdAndUpdate(relayCallId, updateDoc);
    if (!relayCall.aiMode) {
      await maybeCreateInternalVoiceGap({ relayCall, contact, callerQuestion: speech, replyText: reply, userName: user?.name || "the user" });
    }
    if (!relayCall.aiMode) {
      await maybeCreateInternalVoiceGap({ relayCall, contact, callerQuestion: speech, replyText: reply, userName: user?.name || "the user" });
    }

    if (shouldEnd || turnCount + 1 >= MAX_VOICE_TURNS) {
      await maybeExtractVoiceCallIntelligence(relayCallId);
      res.type("text/xml").send(
        buildVoiceRelayGoodbyeTwiml({
          goodbyeText: reply || "Thank you for sharing. Ending the call now. Goodbye.",
          voiceLanguage: relayCall.language || "",
          voiceOverride
        })
      );
      return;
    }

    const actionUrl = `/api/voice/turn/${relayCallId}?t=${encodeURIComponent(token)}`;
    res.type("text/xml").send(
      buildVoiceRelayTurnTwiml({
        reply,
        gatherActionUrl: actionUrl,
        voiceLanguage: relayCall.language || "",
        aiMode: Boolean(relayCall.aiMode),
        voiceOverride
      })
    );
  } catch (err) {
    next(err);
  }
});

router.post("/status/:relayCallId", async (req, res, next) => {
  try {
    const { relayCallId } = req.params;
    const token = String(req.query.t || "");
    const relayCall = await VoiceRelayCall.findById(relayCallId).lean();
    if (!relayCall) {
      res.status(403).json({ ok: false });
      return;
    }
    const callbackSid = String(req.body?.CallSid || "").trim();
    const tokenOk = Boolean(token) && token === relayCall.token;
    const sidOk = Boolean(callbackSid) && callbackSid === String(relayCall.callSid || "");
    // Do not reject Twilio lifecycle callbacks just because token/sid mismatch.
    // We prefer eventual consistency for terminal state over strict callback auth here.
    if (!tokenOk && !sidOk) {
      console.warn(
        `[VOICE-STATUS] auth mismatch accepted relayCallId=${relayCallId} callSid=${callbackSid || "n/a"}`
      );
    }
    const twilioStatus = String(req.body?.CallStatus || "").trim();
    const normalized = normalizeCallStatus(twilioStatus);
    const terminal = ["completed", "rejected", "no_pickup", "cancelled", "failed"].includes(normalized);
    const existingTerminal = String(relayCall.terminalStatus || "");
    const existingIsTerminal = ["completed", "rejected", "no_pickup", "cancelled", "failed"].includes(existingTerminal);
    const finalStatus = existingIsTerminal && !terminal ? existingTerminal : normalized;
    const finalTerminalStatus = terminal
      ? normalized
      : existingIsTerminal
      ? existingTerminal
      : String(relayCall.terminalStatus || "");
    await VoiceRelayCall.findByIdAndUpdate(relayCallId, {
      $set: {
        status: finalStatus,
        terminalStatus: finalTerminalStatus
      },
      $push: {
        statusTimeline: {
          status: finalStatus,
          source: "twilio_status",
          details: `Twilio status: ${twilioStatus || "unknown"}`,
          at: new Date()
        }
      }
    });
    if (["completed", "rejected", "no_pickup", "cancelled", "failed"].includes(finalTerminalStatus)) {
      await maybeExtractVoiceCallIntelligence(relayCallId);
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Backward compatibility for older Twilio callbacks that still hit /gather
router.post("/gather/:relayCallId", async (req, res, next) => {
  req.url = req.url.replace("/gather/", "/turn/");
  router.handle(req, res, next);
});

router.post("/ai-call", requireAuth, async (req, res, next) => {
  try {
    if (req.user?.isGuest) {
      res.status(403).json({ error: "Guest accounts cannot place voice AI calls." });
      return;
    }
    const phone = String(req.body?.phone || "").trim();
    const language = String(req.body?.language || "en").trim().toLowerCase();
    if (!phone) {
      res.status(400).json({ error: "phone is required" });
      return;
    }
    const langCode = language.startsWith("hi") ? "hi-IN" : "en-IN";
    const user = await User.findById(req.user?._id).lean();
    if (!user?._id) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (!String(user.phone || "").trim()) {
      return res.status(400).json({ error: "Set your phone number in Voice Companion before using the service." });
    }
    if (String(user.preferences?.voiceCompanionGender || "unspecified") === "unspecified") {
      return res.status(400).json({ error: "Set your gender in Voice Companion before using the service." });
    }

    let contact = await Contact.findOne({ userId: user._id, email: user.email }).lean();
    if (!contact) {
      contact = await Contact.create({
        userId: user._id,
        name: user.name || "User",
        email: user.email,
        phone,
        type: "self_ai",
        notifyOnCrisis: false
      });
    } else if (phone && String(contact.phone || "").trim() !== phone) {
      await Contact.findByIdAndUpdate(contact._id, { $set: { phone } });
      contact = await Contact.findById(contact._id).lean();
    }

    const token = createVoiceRelayToken();
    const intro = langCode.startsWith("hi")
      ? "?? NitiVox.AI ?? ???? ????????? ?? ????? ???? ?? ?????, English, ?? Hinglish ??? ??? ?? ???? ????"
      : "You are connected to the NitiVox.AI voice companion. You can speak in English, Hindi, or Hinglish.";
    const role = String(user?.preferences?.voiceCompanionRole || "supportive_companion");
    const relayCall = await VoiceRelayCall.create({
      userId: user._id,
      contactId: contact._id,
      toNumber: phone,
      message: intro,
      token,
      status: "queued",
      aiMode: true,
      language: langCode,
      aiRole: role
    });

    const callInfo = await startTwilioVoiceCall({ toNumber: phone, relayCallId: relayCall._id, token });
    await VoiceRelayCall.findByIdAndUpdate(relayCall._id, {
      $set: { callSid: String(callInfo?.sid || ""), status: "dialing" },
      $push: {
        statusTimeline: {
          status: "dialing",
          source: "api",
          details: "AI voice call initiated.",
          at: new Date()
        }
      }
    });

    res.json({ ok: true, relayCallId: relayCall._id, callSid: callInfo?.sid || "" });
  } catch (err) {
    next(err);
  }
});

export default router;






