import { StateGraph } from "@langchain/langgraph";
import { ChatOpenAI } from "@langchain/openai";
import { env } from "../config/env.js";
import { VoiceRelayCall } from "../models/VoiceRelayCall.js";
import { VoiceCompanionProfile } from "../models/VoiceCompanionProfile.js";

function model() {
  return new ChatOpenAI({
    model: env.groqModel,
    temperature: 0.3,
    configuration: {
      apiKey: env.groqApiKey,
      baseURL: "https://api.groq.com/openai/v1"
    }
  });
}

function buildHistoryText(calls) {
  if (!Array.isArray(calls) || !calls.length) return "none";
  return calls
    .map((c, i) => {
      const summary = String(c.intelligenceSummary || "").trim();
      const points = Array.isArray(c.intelligenceKeyPoints) ? c.intelligenceKeyPoints : [];
      const pointsText = points.slice(0, 4).map((p) => `- ${String(p || "").trim()}`).join("\n");
      return `Call ${i + 1} (${c.createdAt ? new Date(c.createdAt).toISOString() : "unknown time"}):
Summary: ${summary || "none"}
Key points:
${pointsText || "none"}`;
    })
    .join("\n\n")
    .slice(0, 5000);
}

function hashHistory(calls) {
  if (!Array.isArray(calls) || !calls.length) return "empty";
  return calls.map((c) => `${c._id}:${c.intelligenceExtractedAt || c.updatedAt || ""}`).join("|");
}

const graph = new StateGraph({
  channels: {
    userId: { value: (x, y) => y ?? x, default: () => "" },
    historyText: { value: (x, y) => y ?? x, default: () => "none" },
    summary: { value: (x, y) => y ?? x, default: () => "" },
    keyMemory: { value: (x, y) => y ?? x, default: () => [] },
    emotionalState: { value: (x, y) => y ?? x, default: () => "neutral" },
    confidence: { value: (x, y) => y ?? x, default: () => "low" },
    supportNeeds: { value: (x, y) => y ?? x, default: () => [] }
  }
})
  .addNode("summarize_node", async (state) => {
    const llm = model();
    const out = await llm.invoke([
      {
        role: "system",
        content:
          "You summarize a user's prior Voice Companion call logs for an empathetic assistant. Return ONLY strict JSON: " +
          '{"summary":"...","key_memory":["...","..."]}. Keep summary under 120 words, key_memory 1-3 short lines. ' +
          "Do not mention you are summarizing logs. Avoid clinical or diagnostic language."
      },
      {
        role: "user",
        content: `Call log history:\n${state.historyText || "none"}`
      }
    ]);
    let summary = "";
    let keyMemory = [];
    try {
      const parsed = JSON.parse(String(out.content || ""));
      summary = String(parsed.summary || "").trim();
      keyMemory = Array.isArray(parsed.key_memory)
        ? parsed.key_memory.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 3)
        : [];
    } catch {
      summary = String(out.content || "").trim().slice(0, 600);
      keyMemory = [];
    }
    return { summary, keyMemory };
  })
  .addNode("emotion_node", async (state) => {
    const llm = model();
    const out = await llm.invoke([
      {
        role: "system",
        content:
          "Infer the user's emotional state from call logs. Return ONLY strict JSON: " +
          '{"emotional_state":"neutral|anxious|sad|angry|overwhelmed|stressed|uplifted","confidence":"low|medium|high","support_needs":["..."]}. ' +
          "support_needs should be 0-3 short phrases like 'listening', 'reassurance', 'problem_solving', 'action_plan'. " +
          "Avoid medical/clinical claims."
      },
      {
        role: "user",
        content: `Call log history:\n${state.historyText || "none"}`
      }
    ]);
    let emotionalState = "neutral";
    let confidence = "low";
    let supportNeeds = [];
    try {
      const parsed = JSON.parse(String(out.content || ""));
      emotionalState = String(parsed.emotional_state || "").trim() || "neutral";
      confidence = String(parsed.confidence || "").trim() || "low";
      supportNeeds = Array.isArray(parsed.support_needs)
        ? parsed.support_needs.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 3)
        : [];
    } catch {
      // keep defaults
    }
    return { emotionalState, confidence, supportNeeds };
  })
  .addEdge("__start__", "summarize_node")
  .addEdge("summarize_node", "emotion_node")
  .addEdge("emotion_node", "__end__")
  .compile();

export async function refreshVoiceCompanionProfile(userId, role = "supportive_companion") {
  const id = String(userId || "").trim();
  if (!id) return { ok: false, reason: "missing_user_id" };
  const roleKey = String(role || "supportive_companion");

  const calls = await VoiceRelayCall.find({
    userId: id,
    aiMode: true,
    aiRole: roleKey,
    intelligenceExtractedAt: { $ne: null }
  })
    .sort({ intelligenceExtractedAt: -1, createdAt: -1 })
    .limit(20)
    .lean();

  if (!calls.length) {
    const profile = await VoiceCompanionProfile.findOneAndUpdate(
      { userId: id, role: roleKey },
      {
        $set: {
          summary: "",
          keyMemory: [],
          emotionalState: "neutral",
          confidence: "low",
          supportNeeds: [],
          lastHistoryHash: "empty",
          lastCallAt: null,
          role: roleKey,
          updatedAt: new Date()
        }
      },
      { upsert: true, new: true }
    ).lean();
    return { ok: true, profile };
  }

  const historyHash = hashHistory(calls);
  const existing = await VoiceCompanionProfile.findOne({ userId: id, role: roleKey }).lean();
  if (existing?.lastHistoryHash && existing.lastHistoryHash === historyHash) {
    return { ok: true, skipped: true, profile: existing };
  }

  const historyText = buildHistoryText(calls);
  const graphOut = await graph.invoke({
    userId: id,
    historyText
  });

  const profile = await VoiceCompanionProfile.findOneAndUpdate(
    { userId: id, role: roleKey },
    {
      $set: {
        summary: String(graphOut.summary || "").trim(),
        keyMemory: Array.isArray(graphOut.keyMemory) ? graphOut.keyMemory : [],
        emotionalState: String(graphOut.emotionalState || "neutral"),
        confidence: String(graphOut.confidence || "low"),
        supportNeeds: Array.isArray(graphOut.supportNeeds) ? graphOut.supportNeeds : [],
        lastHistoryHash: historyHash,
        lastCallAt: calls.length ? calls[0].intelligenceExtractedAt || calls[0].createdAt || null : null,
        role: roleKey,
        updatedAt: new Date()
      }
    },
    { upsert: true, new: true }
  ).lean();

  return { ok: true, profile };
}

export async function getVoiceCompanionProfile(userId, role = "supportive_companion") {
  const id = String(userId || "").trim();
  if (!id) return null;
  const roleKey = String(role || "supportive_companion");
  const profile = await VoiceCompanionProfile.findOne({ userId: id, role: roleKey }).lean();
  if (profile) return profile;
  const refreshed = await refreshVoiceCompanionProfile(id, roleKey);
  return refreshed?.profile || null;
}
