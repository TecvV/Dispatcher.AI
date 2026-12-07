import { api, clearToken, requireSession } from "./client.js";

const els = {
  memoryQuery: document.getElementById("memoryQuery"),
  askMemoryBtn: document.getElementById("askMemoryBtn"),
  memoryAnswer: document.getElementById("memoryAnswer"),
  callLogList: document.getElementById("callLogList"),
  clearLogsBtn: document.getElementById("clearLogsBtn"),
  voiceTrainingLanguage: document.getElementById("voiceTrainingLanguage"),
  voiceTrainingTranscript: document.getElementById("voiceTrainingTranscript"),
  startVoiceTrainingBtn: document.getElementById("startVoiceTrainingBtn"),
  stopVoiceTrainingBtn: document.getElementById("stopVoiceTrainingBtn"),
  saveVoiceTrainingBtn: document.getElementById("saveVoiceTrainingBtn"),
  noteTitle: document.getElementById("noteTitle"),
  noteContent: document.getElementById("noteContent"),
  saveNoteBtn: document.getElementById("saveNoteBtn"),
  memoryNoteList: document.getElementById("memoryNoteList"),
  logoutBtn: document.getElementById("logoutBtn")
};

let state = { guest: false, recentCalls: [], memoryNotes: [] };
let speechRecognition = null;
let speechListening = false;
let finalTranscript = "";

function ui(main, sub = "", tone = "info") {
  window.setUIStatus?.(main, sub, tone);
}

function escapeHtml(value = "") {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getSelectedTrainingLanguage() {
  const value = String(els.voiceTrainingLanguage?.value || "hinglish").trim();
  if (value === "hi-IN") return "hi-IN";
  if (value === "en-IN") return "en-IN";
  return "hinglish";
}

function getRecognitionLanguage() {
  const selected = getSelectedTrainingLanguage();
  if (selected === "hi-IN") return "hi-IN";
  return "en-IN";
}

function renderAnswer(result) {
  if (!result) {
    els.memoryAnswer.style.display = "none";
    return;
  }
  els.memoryAnswer.style.display = "block";
  els.memoryAnswer.innerHTML = `
    <div class="n-answer"><strong>Answer:</strong> ${escapeHtml(result.answer || "")}</div>
    ${(result.evidence || []).length ? `<ul class="n-bullets">${result.evidence.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : ""}
    <p class="n-muted">Confidence: ${escapeHtml(result.confidence || "low")}</p>
  `;
}

function renderLogs(calls = []) {
  if (!calls.length) {
    els.callLogList.innerHTML = '<div class="n-empty">No call intelligence logs yet. Once voice calls finish, their summaries and key ideas will appear here.</div>';
    return;
  }
  els.callLogList.innerHTML = calls.map((call) => `
    <article class="n-log-card">
      <div class="n-row-between">
        <div>
          <h4>${escapeHtml(call.contactName || "Unknown contact")}</h4>
          <p class="n-muted">${escapeHtml(new Date(call.createdAt || Date.now()).toLocaleString())}</p>
        </div>
        <span class="n-status ${["completed"].includes(String(call.terminalStatus || call.status || "")) ? "ok" : ""}">${escapeHtml(call.terminalStatus || call.status || "queued")}</span>
      </div>
      <div class="n-highlight" style="margin-top: 0.8rem;">
        <strong>Message sent by NitiVox</strong>
        <div class="n-answer">${escapeHtml(call.message || "No outbound message captured.")}</div>
      </div>
      <div class="n-highlight" style="margin-top: 0.8rem;">
        <strong>Important ideas captured from contact</strong>
        <div class="n-answer">${escapeHtml(call.summary || "No key summary captured yet.")}</div>
        ${(call.keyPoints || []).length ? `<ul class="n-bullets">${call.keyPoints.map((point) => `<li>${escapeHtml(point)}</li>`).join("")}</ul>` : ""}
      </div>
    </article>
  `).join("");
}

function renderNotes(notes = []) {
  if (!notes.length) {
    els.memoryNoteList.innerHTML = '<div class="n-empty">No reusable voice memory notes yet.</div>';
    return;
  }
  els.memoryNoteList.innerHTML = notes.map((note) => `
    <article class="n-log-card">
      <div class="n-row-between">
        <div>
          <h4>${escapeHtml(note.title || "Voice memory note")}</h4>
          <p class="n-muted">${escapeHtml(String(note.sourceType || "manual_note").replace(/_/g, " "))}</p>
        </div>
        <span class="n-status">${escapeHtml(new Date(note.createdAt || Date.now()).toLocaleDateString())}</span>
      </div>
      <div class="n-answer">${escapeHtml(note.content || "")}</div>
    </article>
  `).join("");
}

function createSpeechRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) return null;
  const recognition = new SpeechRecognition();
  recognition.lang = getRecognitionLanguage();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.onstart = () => {
    speechListening = true;
    ui("Voice training is live.", "Speak naturally. NitiVox is capturing your context in real time.", "ok");
  };
  recognition.onresult = (event) => {
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const text = String(event.results[i][0]?.transcript || "").trim();
      if (!text) continue;
      if (event.results[i].isFinal) {
        finalTranscript = `${finalTranscript} ${text}`.trim();
      } else {
        interim = `${interim} ${text}`.trim();
      }
    }
    if (els.voiceTrainingTranscript) {
      els.voiceTrainingTranscript.value = [finalTranscript, interim].filter(Boolean).join(" ").trim();
    }
  };
  recognition.onerror = (event) => {
    speechListening = false;
    ui("Voice training stopped.", `Speech recognition error: ${event.error || "unknown error"}.`, "error");
  };
  recognition.onend = () => {
    speechListening = false;
  };
  return recognition;
}

async function loadHub() {
  await requireSession();
  const data = await api("/api/nitivox/bootstrap");
  state = data;
  renderLogs(state.recentCalls || []);
  renderNotes(state.memoryNotes || []);
}

els.askMemoryBtn?.addEventListener("click", async () => {
  try {
    ui("Querying voice memory...", "NitiVox is searching prior call intelligence and notes.");
    const out = await api("/api/nitivox/memory/query", {
      method: "POST",
      body: JSON.stringify({ query: els.memoryQuery.value })
    });
    renderAnswer(out.result || null);
    ui("Memory answer ready.", "Relevant evidence has been attached below.", "ok");
  } catch (err) {
    ui("Could not query voice memory.", err.message, "error");
  }
});

els.saveNoteBtn?.addEventListener("click", async () => {
  try {
    ui("Saving voice memory note...", "Adding a reusable fact to NitiVox memory.");
    await api("/api/nitivox/memory", {
      method: "POST",
      body: JSON.stringify({ title: els.noteTitle.value, content: els.noteContent.value, sourceType: "manual_note" })
    });
    els.noteTitle.value = "";
    els.noteContent.value = "";
    ui("Voice memory note saved.", "This note can now be used in future conversations.", "ok");
    await loadHub();
  } catch (err) {
    ui("Could not save note.", err.message, "error");
  }
});

els.startVoiceTrainingBtn?.addEventListener("click", () => {
  try {
    if (!speechRecognition) speechRecognition = createSpeechRecognition();
    if (!speechRecognition) {
      ui("Voice training is unavailable.", "Your browser does not support in-browser speech recognition.", "error");
      return;
    }
    if (speechListening) return;
    finalTranscript = String(els.voiceTrainingTranscript?.value || "").trim();
    speechRecognition.lang = getRecognitionLanguage();
    speechRecognition.start();
  } catch (err) {
    ui("Could not start voice training.", err.message, "error");
  }
});

els.stopVoiceTrainingBtn?.addEventListener("click", () => {
  if (speechRecognition && speechListening) {
    speechRecognition.stop();
    ui("Voice training paused.", "Review the transcript and save it when ready.", "info");
  }
});

els.saveVoiceTrainingBtn?.addEventListener("click", async () => {
  try {
    const transcript = String(els.voiceTrainingTranscript?.value || "").trim();
    if (!transcript) throw new Error("Record or paste spoken training first.");
    const language = getSelectedTrainingLanguage();
    ui("Saving spoken training...", "NitiVox is distilling your spoken context into reusable memory.", "info");
    await api("/api/nitivox/memory/train", {
      method: "POST",
      body: JSON.stringify({ transcript, language })
    });
    if (els.voiceTrainingTranscript) els.voiceTrainingTranscript.value = "";
    finalTranscript = "";
    ui("Voice training saved.", "The spoken context is now part of NitiVox memory.", "ok");
    await loadHub();
  } catch (err) {
    ui("Could not save voice training.", err.message, "error");
  }
});

els.clearLogsBtn?.addEventListener("click", async () => {
  const ok = window.confirm("Delete all saved call intelligence logs? This clears the logs from the UI and backend.");
  if (!ok) return;
  try {
    ui("Deleting call logs...", "Removing saved voice-call history.");
    await api("/api/nitivox/call-logs", { method: "DELETE" });
    ui("Call logs deleted.", "Only memory notes remain.", "ok");
    await loadHub();
  } catch (err) {
    ui("Could not delete call logs.", err.message, "error");
  }
});

els.logoutBtn?.addEventListener("click", async () => {
  try { await api("/api/auth/logout", { method: "POST" }); } catch {}
  clearToken();
  window.location.href = "/login";
});

loadHub().catch((err) => ui("Intelligence Hub failed to load.", err.message, "error"));
