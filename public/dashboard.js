import { api, clearToken, requireSession } from "./client.js";

const els = {
  welcomeText: document.getElementById("welcomeText"),
  overviewKpis: document.getElementById("overviewKpis"),
  contactPicker: document.getElementById("contactPicker"),
  recentCalls: document.getElementById("recentCalls"),
  researchObjective: document.getElementById("researchObjective"),
  researchScript: document.getElementById("researchScript"),
  researchLanguage: document.getElementById("researchLanguage"),
  launchResearchBtn: document.getElementById("launchResearchBtn"),
  synthesizeBtn: document.getElementById("synthesizeBtn"),
  researchSynthesis: document.getElementById("researchSynthesis"),
  bodyDoublePhone: document.getElementById("bodyDoublePhone"),
  bodyDoubleLanguage: document.getElementById("bodyDoubleLanguage"),
  bodyDoubleRole: document.getElementById("bodyDoubleRole"),
  saveSettingsBtn: document.getElementById("saveSettingsBtn"),
  startBodyDoubleBtn: document.getElementById("startBodyDoubleBtn"),
  contactName: document.getElementById("contactName"),
  contactEmail: document.getElementById("contactEmail"),
  contactPhone: document.getElementById("contactPhone"),
  contactType: document.getElementById("contactType"),
  addContactBtn: document.getElementById("addContactBtn"),
  logoutBtn: document.getElementById("logoutBtn")
};

let state = { guest: false, user: null, contacts: [], recentCalls: [], settings: null };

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

function selectedContactIds() {
  return [...document.querySelectorAll(".n-checkbox[data-contact-id]:checked")].map((el) => el.dataset.contactId);
}

function renderOverview(overview = {}) {
  const cards = [
    [overview.contactsCount ?? 0, "Saved contacts"],
    [overview.phoneReadyCount ?? 0, "Phone-ready contacts"],
    [overview.activeCallsCount ?? 0, "Live calls"],
    [overview.memoriesIndexed ?? 0, "Memories indexed"]
  ];
  els.overviewKpis.innerHTML = cards.map(([value, label]) => `
    <div class="n-kpi">
      <strong>${escapeHtml(String(value))}</strong>
      <span>${escapeHtml(label)}</span>
    </div>
  `).join("");
}

function renderContacts(contacts = []) {
  if (!contacts.length) {
    els.contactPicker.innerHTML = '<div class="n-empty">No contacts yet. Add at least one contact with a phone number to launch voice calls.</div>';
    return;
  }
  els.contactPicker.innerHTML = contacts.map((contact) => {
    const phoneReady = Boolean(String(contact.phone || "").trim());
    return `
      <label class="n-contact-card ${phoneReady ? "" : "disabled"}">
        <div class="n-contact-top">
          <div>
            <h4 class="n-contact-name">${escapeHtml(contact.name || "Unnamed")}</h4>
            <div class="n-tags">
              <span class="n-tag">${escapeHtml(contact.type || "other")}</span>
              <span class="n-tag">${phoneReady ? "phone ready" : "no phone"}</span>
            </div>
          </div>
          <input class="n-checkbox" data-contact-id="${escapeHtml(contact._id || contact.id || "")}" type="checkbox" ${phoneReady ? "" : "disabled"} />
        </div>
        <p class="n-muted">${escapeHtml(contact.email || "No email")}</p>
        <p class="n-muted">${escapeHtml(contact.phone || "Phone not configured")}</p>
      </label>
    `;
  }).join("");
}

function renderCalls(calls = []) {
  if (!calls.length) {
    els.recentCalls.innerHTML = '<div class="n-empty">No calls yet. Launch research calls or start an AI body-double call to see live voice activity here.</div>';
    return;
  }
  els.recentCalls.innerHTML = calls.map((call) => {
    const statusClass = ["completed", "resolved"].includes(String(call.terminalStatus || call.status || "")) ? "ok" : ["failed", "rejected", "no_pickup"].includes(String(call.terminalStatus || call.status || "")) ? "warn" : "";
    return `
      <article class="n-log-card">
        <div class="n-row-between">
          <div>
            <h4>${escapeHtml(call.contactName || "Unknown contact")}</h4>
            <p class="n-muted">${escapeHtml(call.aiMode ? "AI Body Double" : "Research / outbound voice call")}</p>
          </div>
          <span class="n-status ${statusClass}">${escapeHtml(call.terminalStatus || call.status || "queued")}</span>
        </div>
        <p class="n-muted">${escapeHtml(call.message || "")}</p>
        ${call.summary ? `<div class="n-highlight"><strong>Call intelligence:</strong><div class="n-answer">${escapeHtml(call.summary)}</div></div>` : ""}
        ${(call.keyPoints || []).length ? `<ul class="n-bullets">${call.keyPoints.map((point) => `<li>${escapeHtml(point)}</li>`).join("")}</ul>` : ""}
      </article>
    `;
  }).join("");
}

function renderSynthesis(synthesis) {
  if (!synthesis || (!synthesis.summary && !(synthesis.patterns || []).length && !synthesis.recommendation)) {
    els.researchSynthesis.innerHTML = 'Run synthesis after calls finish and NitiVox will extract consensus, disagreements, and a practical recommendation.';
    return;
  }
  els.researchSynthesis.innerHTML = `
    <div class="n-answer"><strong>Summary:</strong> ${escapeHtml(synthesis.summary || "")}</div>
    ${(synthesis.patterns || []).length ? `<ul class="n-bullets">${synthesis.patterns.map((pattern) => `<li>${escapeHtml(pattern)}</li>`).join("")}</ul>` : ""}
    ${synthesis.recommendation ? `<p class="n-answer"><strong>Recommendation:</strong> ${escapeHtml(synthesis.recommendation)}</p>` : ""}
  `;
}

async function loadBootstrap() {
  const user = await requireSession();
  if (!user) return;
  const data = await api("/api/nitivox/bootstrap");
  state = data;
  els.welcomeText.textContent = state.guest
    ? "Guest demo is active. You can explore the voice workflows, but real telephony requires a signed-in account."
    : `Welcome back, ${state.user?.name || user.name}. Launch voice workflows, body-double calls, and multi-contact research from here.`;
  els.bodyDoubleLanguage.value = state.settings?.preferredLanguage || "hinglish";
  els.bodyDoubleRole.value = state.settings?.bodyDoubleRole || "supportive_companion";
  renderOverview(state.overview || {});
  renderContacts(state.contacts || []);
  renderCalls(state.recentCalls || []);
  renderSynthesis(state.researchSynthesis || null);
}

els.launchResearchBtn?.addEventListener("click", async () => {
  try {
    const contactIds = selectedContactIds();
    ui("Launching research calls...", "NitiVox is dialing selected contacts.");
    const out = await api("/api/nitivox/research-calls", {
      method: "POST",
      body: JSON.stringify({
        objective: els.researchObjective.value,
        script: els.researchScript.value,
        contactIds,
        language: els.researchLanguage.value
      })
    });
    ui("Research calls launched.", `${out.launched || 0} voice calls queued.`, "ok");
    await loadBootstrap();
  } catch (err) {
    ui("Could not launch research calls.", err.message, "error");
  }
});

els.synthesizeBtn?.addEventListener("click", async () => {
  try {
    ui("Synthesizing call findings...", "NitiVox is comparing recent call intelligence.");
    const out = await api("/api/nitivox/research-synthesis", {
      method: "POST",
      body: JSON.stringify({
        objective: els.researchObjective.value,
        callIds: (state.recentCalls || []).map((call) => call.id)
      })
    });
    renderSynthesis(out.result || null);
    ui("Research synthesis ready.", "Consensus and recommendation have been updated.", "ok");
  } catch (err) {
    ui("Could not synthesize findings.", err.message, "error");
  }
});

els.saveSettingsBtn?.addEventListener("click", async () => {
  try {
    ui("Saving voice settings...", "Applying preferred language and body-double role.");
    await api("/api/nitivox/settings", {
      method: "PUT",
      body: JSON.stringify({
        preferredLanguage: els.bodyDoubleLanguage.value,
        bodyDoubleRole: els.bodyDoubleRole.value,
        ghostModeEnabled: state.settings?.ghostModeEnabled ?? true,
        ambientMonitoringEnabled: state.settings?.ambientMonitoringEnabled ?? false,
        telegramCommandCenterEnabled: state.settings?.telegramCommandCenterEnabled ?? true
      })
    });
    ui("Voice settings saved.", "NitiVox will use the updated defaults.", "ok");
    await loadBootstrap();
  } catch (err) {
    ui("Could not save settings.", err.message, "error");
  }
});

els.startBodyDoubleBtn?.addEventListener("click", async () => {
  try {
    ui("Starting AI body-double call...", "NitiVox is dialing the number now.");
    await api("/api/voice/ai-call", {
      method: "POST",
      body: JSON.stringify({
        phone: els.bodyDoublePhone.value,
        language: els.bodyDoubleLanguage.value
      })
    });
    ui("AI body-double call started.", "Watch recent voice activity for status updates.", "ok");
    await loadBootstrap();
  } catch (err) {
    ui("Could not start AI call.", err.message, "error");
  }
});

els.addContactBtn?.addEventListener("click", async () => {
  try {
    ui("Saving contact...", "Adding a new contact to NitiVox.");
    await api("/api/contacts", {
      method: "POST",
      body: JSON.stringify({
        name: els.contactName.value,
        email: els.contactEmail.value,
        phone: els.contactPhone.value,
        type: els.contactType.value
      })
    });
    els.contactName.value = "";
    els.contactEmail.value = "";
    els.contactPhone.value = "";
    els.contactType.value = "friend";
    ui("Contact saved.", "You can now use this contact in voice workflows.", "ok");
    await loadBootstrap();
  } catch (err) {
    ui("Could not save contact.", err.message, "error");
  }
});

els.logoutBtn?.addEventListener("click", async () => {
  try { await api("/api/auth/logout", { method: "POST" }); } catch {}
  clearToken();
  window.location.href = "/login";
});

loadBootstrap().catch((err) => ui("Voice Console failed to load.", err.message, "error"));
