import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { Contact } from "../models/Contact.js";
import { User } from "../models/User.js";
import { VoiceRelayCall } from "../models/VoiceRelayCall.js";
import { VoiceMemoryNote } from "../models/VoiceMemoryNote.js";
import { ensureGuestSession } from "../services/guestSessionStore.js";
import { createVoiceRelayToken, startTwilioVoiceCall } from "../services/voiceCallService.js";
import { answerVoiceMemoryQuery, distillVoiceTrainingMemory, rewriteDispatchMessage, summarizeResearchCallResults } from "../services/llm.js";
import { maybeExtractVoiceCallIntelligence } from "../services/voiceIntelligenceService.js";

const router = Router();
router.use(requireAuth);

const DEFAULT_SETTINGS = {
  preferredLanguage: "hinglish",
  bodyDoubleRole: "supportive_companion",
  ghostModeEnabled: true,
  ambientMonitoringEnabled: false,
  telegramCommandCenterEnabled: true
};

function isGuest(req) {
  return Boolean(req.user?.isGuest);
}

function getGuestSession(req) {
  const session = ensureGuestSession(req.user.guestId || req.user._id, {
    name: req.user.name,
    email: req.user.email
  });
  session.voiceMemoryNotes = Array.isArray(session.voiceMemoryNotes) ? session.voiceMemoryNotes : [];
  session.nitivoxSettings = { ...DEFAULT_SETTINGS, ...(session.nitivoxSettings || {}) };
  session.callLogs = Array.isArray(session.callLogs) ? session.callLogs : [];
  session.nitivoxDemo = session.nitivoxDemo || {
    analytics: {
      callsHandled: 12,
      bodyDoubleSessions: 4,
      silentMonitors: 3,
      memoriesIndexed: 19
    }
  };
  return session;
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeLanguage(raw = "hinglish") {
  const value = String(raw || "hinglish").trim().toLowerCase();
  if (value.includes("hi") && !value.includes("en")) return "hi-IN";
  return "en-IN";
}

async function getUserSettings(userId) {
  const user = await User.findById(userId).lean();
  return {
    ...DEFAULT_SETTINGS,
    preferredLanguage: user?.nitiVox?.preferredLanguage || "hinglish",
    bodyDoubleRole: user?.nitiVox?.bodyDoubleRole || user?.preferences?.voiceCompanionRole || "supportive_companion",
    ghostModeEnabled: user?.nitiVox?.ghostModeEnabled ?? true,
    ambientMonitoringEnabled: user?.nitiVox?.ambientMonitoringEnabled ?? false,
    telegramCommandCenterEnabled: user?.nitiVox?.telegramCommandCenterEnabled ?? true
  };
}

async function setUserSettings(userId, patch = {}) {
  const current = await getUserSettings(userId);
  const next = {
    ...current,
    ...patch
  };
  await User.findByIdAndUpdate(userId, {
    $set: {
      "nitiVox.preferredLanguage": next.preferredLanguage,
      "nitiVox.bodyDoubleRole": next.bodyDoubleRole,
      "nitiVox.ghostModeEnabled": Boolean(next.ghostModeEnabled),
      "nitiVox.ambientMonitoringEnabled": Boolean(next.ambientMonitoringEnabled),
      "nitiVox.telegramCommandCenterEnabled": Boolean(next.telegramCommandCenterEnabled),
      "preferences.voiceCompanionRole": next.bodyDoubleRole,
      "preferences.language": next.preferredLanguage
    }
  });
  return next;
}

function formatCallLog(call, contactMap = new Map()) {
  const contactName = contactMap.get(String(call.contactId || "")) || "Unknown contact";
  return {
    id: String(call._id),
    contactId: String(call.contactId || ""),
    contactName,
    status: String(call.status || "queued"),
    terminalStatus: String(call.terminalStatus || ""),
    createdAt: call.createdAt,
    updatedAt: call.updatedAt,
    language: String(call.language || "en-IN"),
    aiMode: Boolean(call.aiMode),
    aiRole: String(call.aiRole || "supportive_companion"),
    message: String(call.message || ""),
    summary: String(call.intelligenceSummary || "").trim(),
    keyPoints: Array.isArray(call.intelligenceKeyPoints) ? call.intelligenceKeyPoints : [],
    statusTimeline: Array.isArray(call.statusTimeline) ? call.statusTimeline : [],
    turns: Array.isArray(call.turns) ? call.turns : []
  };
}

function buildMemoryPayload({ callLogs = [], notes = [] } = {}) {
  const callItems = callLogs.map((call) => ({
    title: `Call with ${call.contactName}`,
    content: [
      call.message ? `Message sent: ${call.message}` : "",
      call.summary ? `Captured summary: ${call.summary}` : "",
      ...(Array.isArray(call.keyPoints) ? call.keyPoints.map((p) => `Point: ${p}`) : [])
    ]
      .filter(Boolean)
      .join("\n"),
    sourceType: call.aiMode ? "body_double_call" : "research_call",
    source: call.aiMode ? "body_double_call" : "research_call",
    createdAt: call.createdAt
  }));
  const noteItems = notes.map((note) => ({
    title: String(note.title || "Voice memory note"),
    content: String(note.content || ""),
    sourceType: String(note.sourceType || "manual_note"),
    source: String(note.sourceType || "manual_note"),
    createdAt: note.createdAt
  }));
  return [...callItems, ...noteItems].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

router.get("/bootstrap", async (req, res, next) => {
  try {
    if (isGuest(req)) {
      const session = getGuestSession(req);
      return res.json({
        guest: true,
        user: req.user,
        settings: session.nitivoxSettings,
        overview: {
          contactsCount: session.contacts.length,
          phoneReadyCount: session.contacts.filter((c) => String(c.phone || "").trim()).length,
          recentCallsCount: session.callLogs.length,
          memoryNotesCount: session.voiceMemoryNotes.length,
          activeCallsCount: session.callLogs.filter((c) => ["queued", "dialing", "ringing", "in_progress"].includes(String(c.status || ""))).length,
          ...session.nitivoxDemo.analytics
        },
        contacts: session.contacts,
        recentCalls: session.callLogs,
        memoryNotes: session.voiceMemoryNotes,
        researchSynthesis: session.researchSynthesis || null
      });
    }

    const [contacts, calls, notes, settings] = await Promise.all([
      Contact.find({ userId: req.user._id }).sort({ createdAt: -1 }).lean(),
      VoiceRelayCall.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(24).lean(),
      VoiceMemoryNote.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(32).lean(),
      getUserSettings(req.user._id)
    ]);
    const contactMap = new Map(contacts.map((c) => [String(c._id), c.name]));
    const recentCalls = calls.map((call) => formatCallLog(call, contactMap));

    return res.json({
      guest: false,
      user: {
        id: String(req.user._id),
        name: req.user.name,
        email: req.user.email,
        phone: req.user.phone || ""
      },
      settings,
      overview: {
        contactsCount: contacts.length,
        phoneReadyCount: contacts.filter((c) => String(c.phone || "").trim()).length,
        recentCallsCount: recentCalls.length,
        memoryNotesCount: notes.length,
        activeCallsCount: recentCalls.filter((c) => ["queued", "dialing", "ringing", "in_progress"].includes(c.status)).length,
        callsHandled: recentCalls.length,
        bodyDoubleSessions: recentCalls.filter((c) => c.aiMode).length,
        silentMonitors: recentCalls.filter((c) => c.aiMode).length,
        memoriesIndexed: notes.length + recentCalls.filter((c) => c.summary || (c.keyPoints || []).length).length
      },
      contacts,
      recentCalls,
      memoryNotes: notes,
      researchSynthesis: null
    });
  } catch (err) {
    next(err);
  }
});

router.get("/settings", async (req, res, next) => {
  try {
    if (isGuest(req)) {
      const session = getGuestSession(req);
      return res.json({ settings: session.nitivoxSettings, guest: true });
    }
    const settings = await getUserSettings(req.user._id);
    return res.json({ settings, guest: false });
  } catch (err) {
    next(err);
  }
});

router.put("/settings", async (req, res, next) => {
  try {
    const patch = {
      preferredLanguage: String(req.body?.preferredLanguage || "hinglish").trim().toLowerCase(),
      bodyDoubleRole: String(req.body?.bodyDoubleRole || "supportive_companion").trim(),
      ghostModeEnabled: Boolean(req.body?.ghostModeEnabled),
      ambientMonitoringEnabled: Boolean(req.body?.ambientMonitoringEnabled),
      telegramCommandCenterEnabled: Boolean(req.body?.telegramCommandCenterEnabled)
    };
    if (isGuest(req)) {
      const session = getGuestSession(req);
      session.nitivoxSettings = { ...session.nitivoxSettings, ...patch };
      return res.json({ ok: true, settings: session.nitivoxSettings, guest: true });
    }
    const settings = await setUserSettings(req.user._id, patch);
    return res.json({ ok: true, settings, guest: false });
  } catch (err) {
    next(err);
  }
});

router.post("/research-calls", async (req, res, next) => {
  try {
    const objective = String(req.body?.objective || "").trim();
    const script = String(req.body?.script || "").trim();
    const contactIds = Array.isArray(req.body?.contactIds) ? req.body.contactIds.map((x) => String(x)) : [];
    const language = String(req.body?.language || "hinglish").trim().toLowerCase();
    if (!objective || !script || !contactIds.length) {
      return res.status(400).json({ error: "objective, script and contactIds are required." });
    }
    if (isGuest(req)) {
      return res.status(403).json({ error: "Guest mode can browse the console, but live outbound telephony requires a signed-in account." });
    }

    const contacts = await Contact.find({ userId: req.user._id, _id: { $in: contactIds } }).lean();
    const selected = contacts.filter((c) => String(c.phone || "").trim());
    if (!selected.length) {
      return res.status(400).json({ error: "Select at least one contact with a phone number." });
    }

    const forceFormal = selected.length > 1;
    const createdCalls = [];
    for (const contact of selected) {
      const rewritten = await rewriteDispatchMessage({
        mode: "voice_call",
        userName: req.user.name,
        recipientLabel: selected.map((c) => c.name).join(", "),
        recipientName: contact.name,
        recipientType: contact.type || "other",
        context: `${objective}. ${script}`,
        forceFormal
      });
      const token = createVoiceRelayToken();
      const relayCall = await VoiceRelayCall.create({
        userId: req.user._id,
        contactId: contact._id,
        toNumber: String(contact.phone || "").trim(),
        message: String(rewritten.text || script).trim(),
        token,
        status: "queued",
        language: normalizeLanguage(language),
        aiMode: false,
        aiRole: "research_calls",
        statusTimeline: [{ status: "queued", source: "nitivox", details: `Research objective: ${objective}`, at: new Date() }]
      });
      try {
        const twilioCall = await startTwilioVoiceCall({ toNumber: relayCall.toNumber, relayCallId: relayCall._id, token });
        await VoiceRelayCall.findByIdAndUpdate(relayCall._id, {
          $set: { callSid: String(twilioCall?.sid || ""), status: "dialing" },
          $push: { statusTimeline: { status: "dialing", source: "nitivox", details: "Outbound research call started.", at: new Date() } }
        });
      } catch (err) {
        await VoiceRelayCall.findByIdAndUpdate(relayCall._id, {
          $set: { status: "failed", terminalStatus: "failed" },
          $push: { statusTimeline: { status: "failed", source: "nitivox", details: String(err?.message || err), at: new Date() } }
        });
      }
      createdCalls.push(relayCall._id);
    }

    return res.status(201).json({ ok: true, createdCallIds: createdCalls.map(String), launched: createdCalls.length });
  } catch (err) {
    next(err);
  }
});

router.post("/research-synthesis", async (req, res, next) => {
  try {
    const callIds = Array.isArray(req.body?.callIds) ? req.body.callIds.map((x) => String(x)) : [];
    const objective = String(req.body?.objective || "").trim();
    if (isGuest(req)) {
      const session = getGuestSession(req);
      const recent = (session.callLogs || []).slice(0, 8);
      if (!recent.length) return res.status(400).json({ error: "No guest call summaries available yet." });
      const result = await summarizeResearchCallResults({
        objective,
        contacts: recent.map((c) => ({ name: c.contactName, summary: c.summary, keyPoints: c.keyPoints }))
      });
      session.researchSynthesis = result;
      return res.json({ ok: true, result, guest: true });
    }

    const filter = { userId: req.user._id };
    if (callIds.length) filter._id = { $in: callIds };
    const calls = await VoiceRelayCall.find(filter).sort({ createdAt: -1 }).limit(8).lean();
    const contacts = await Contact.find({ userId: req.user._id }).lean();
    const contactMap = new Map(contacts.map((c) => [String(c._id), c.name]));
    const result = await summarizeResearchCallResults({
      objective,
      contacts: calls.map((call) => ({
        name: contactMap.get(String(call.contactId || "")) || "Unknown contact",
        summary: call.intelligenceSummary,
        keyPoints: call.intelligenceKeyPoints
      }))
    });
    return res.json({ ok: true, result, guest: false });
  } catch (err) {
    next(err);
  }
});

router.get("/call-logs", async (req, res, next) => {
  try {
    if (isGuest(req)) {
      const session = getGuestSession(req);
      return res.json({ logs: session.callLogs, guest: true });
    }
    const contacts = await Contact.find({ userId: req.user._id }).lean();
    const calls = await VoiceRelayCall.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(36).lean();
    const contactMap = new Map(contacts.map((c) => [String(c._id), c.name]));
    return res.json({ logs: calls.map((call) => formatCallLog(call, contactMap)), guest: false });
  } catch (err) {
    next(err);
  }
});

router.delete("/call-logs", async (req, res, next) => {
  try {
    if (isGuest(req)) {
      const session = getGuestSession(req);
      session.callLogs = [];
      return res.json({ ok: true, guest: true });
    }
    await VoiceRelayCall.deleteMany({ userId: req.user._id });
    return res.json({ ok: true, guest: false });
  } catch (err) {
    next(err);
  }
});

router.get("/memory", async (req, res, next) => {
  try {
    if (isGuest(req)) {
      const session = getGuestSession(req);
      return res.json({ notes: session.voiceMemoryNotes, guest: true });
    }
    const notes = await VoiceMemoryNote.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(48).lean();
    return res.json({ notes, guest: false });
  } catch (err) {
    next(err);
  }
});

router.post("/memory", async (req, res, next) => {
  try {
    const title = String(req.body?.title || "").trim();
    const content = String(req.body?.content || "").trim();
    const sourceType = String(req.body?.sourceType || "manual_note").trim();
    const tags = Array.isArray(req.body?.tags) ? req.body.tags.map((x) => String(x).trim()).filter(Boolean) : [];
    const contactId = String(req.body?.contactId || "").trim();
    const language = String(req.body?.language || "hinglish").trim() || "hinglish";
    if (!content) return res.status(400).json({ error: "content is required." });

    if (isGuest(req)) {
      const session = getGuestSession(req);
      const note = {
        _id: `guest_note_${Date.now()}`,
        title,
        content,
        sourceType,
        tags,
        contactId,
        createdAt: nowIso()
      };
      session.voiceMemoryNotes.unshift(note);
      session.voiceMemoryNotes = session.voiceMemoryNotes.slice(0, 64);
      return res.status(201).json(note);
    }

    const note = await VoiceMemoryNote.create({
      userId: req.user._id,
      contactId: contactId || null,
      title,
      content,
      sourceType,
      tags,
      language
    });
    return res.status(201).json(note);
  } catch (err) {
    next(err);
  }
});


router.post("/memory/train", async (req, res, next) => {
  try {
    const transcript = String(req.body?.transcript || "").trim();
    const contactId = String(req.body?.contactId || "").trim();
    const language = String(req.body?.language || "hinglish").trim() || "hinglish";
    if (!transcript) return res.status(400).json({ error: "transcript is required." });

    const distilled = await distillVoiceTrainingMemory({
      userName: req.user?.name || "User",
      transcript
    });

    if (isGuest(req)) {
      const session = getGuestSession(req);
      const note = {
        _id: `guest_note_${Date.now()}`,
        title: String(distilled.title || "Voice training memory"),
        content: String(distilled.content || transcript),
        sourceType: "voice_training",
        tags: Array.isArray(distilled.tags) ? distilled.tags : ["voice-training"],
        contactId,
        createdAt: nowIso(),
        metadata: { rawTranscript: transcript, language }
      };
      session.voiceMemoryNotes.unshift(note);
      session.voiceMemoryNotes = session.voiceMemoryNotes.slice(0, 64);
      return res.status(201).json({ ok: true, note, guest: true });
    }

    const note = await VoiceMemoryNote.create({
      userId: req.user._id,
      contactId: contactId || null,
      title: String(distilled.title || "Voice training memory"),
      content: String(distilled.content || transcript),
      sourceType: "voice_training",
      tags: Array.isArray(distilled.tags) ? distilled.tags : ["voice-training"],
      language,
      metadata: { rawTranscript: transcript, language }
    });

    return res.status(201).json({ ok: true, note, guest: false });
  } catch (err) {
    next(err);
  }
});

router.post("/memory/query", async (req, res, next) => {
  try {
    const query = String(req.body?.query || "").trim();
    if (!query) return res.status(400).json({ error: "query is required." });

    if (isGuest(req)) {
      const session = getGuestSession(req);
      const memoryItems = buildMemoryPayload({ callLogs: session.callLogs, notes: session.voiceMemoryNotes });
      const result = await answerVoiceMemoryQuery({ userName: req.user.name, query, memoryItems });
      return res.json({ ok: true, result, guest: true });
    }

    const contacts = await Contact.find({ userId: req.user._id }).lean();
    const calls = await VoiceRelayCall.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(20).lean();
    const notes = await VoiceMemoryNote.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(20).lean();
    const contactMap = new Map(contacts.map((c) => [String(c._id), c.name]));
    const memoryItems = buildMemoryPayload({ callLogs: calls.map((c) => formatCallLog(c, contactMap)), notes });
    const result = await answerVoiceMemoryQuery({ userName: req.user.name, query, memoryItems });
    return res.json({ ok: true, result, guest: false });
  } catch (err) {
    next(err);
  }
});

router.post("/refresh-call-intelligence", async (req, res, next) => {
  try {
    const callIds = Array.isArray(req.body?.callIds) ? req.body.callIds.map((x) => String(x)) : [];
    if (isGuest(req)) return res.json({ ok: true, refreshed: 0, guest: true });
    let refreshed = 0;
    for (const callId of callIds) {
      const result = await maybeExtractVoiceCallIntelligence(callId, { force: true });
      if (result?.ok) refreshed += 1;
    }
    return res.json({ ok: true, refreshed, guest: false });
  } catch (err) {
    next(err);
  }
});

export default router;






