import { api, clearToken, requireSession } from "./client.js";

const els = {
  labLanguage: document.getElementById("labLanguage"),
  labRole: document.getElementById("labRole"),
  ghostToggle: document.getElementById("ghostToggle"),
  ambientToggle: document.getElementById("ambientToggle"),
  saveLabSettingsBtn: document.getElementById("saveLabSettingsBtn"),
  labStatus: document.getElementById("labStatus"),
  logoutBtn: document.getElementById("logoutBtn")
};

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

async function loadSettings() {
  await requireSession();
  const out = await api("/api/nitivox/settings");
  const settings = out.settings || {};
  els.labLanguage.value = settings.preferredLanguage || "hinglish";
  els.labRole.value = settings.bodyDoubleRole || "supportive_companion";
  els.ghostToggle.checked = Boolean(settings.ghostModeEnabled);
  els.ambientToggle.checked = Boolean(settings.ambientMonitoringEnabled);
  els.labStatus.innerHTML = `
    <div class="n-answer"><strong>Default language:</strong> ${escapeHtml(settings.preferredLanguage || "hinglish")}</div>
    <div class="n-answer"><strong>Body-double role:</strong> ${escapeHtml(settings.bodyDoubleRole || "supportive_companion")}</div>
    <div class="n-answer"><strong>Ghost Mode:</strong> ${settings.ghostModeEnabled ? "Enabled" : "Disabled"}</div>
    <div class="n-answer"><strong>Ambient Intelligence:</strong> ${settings.ambientMonitoringEnabled ? "Enabled" : "Disabled"}</div>
    <div class="n-answer"><strong>Telegram Command Center:</strong> ${settings.telegramCommandCenterEnabled ? "Enabled" : "Disabled"}</div>
  `;
}

els.saveLabSettingsBtn?.addEventListener("click", async () => {
  try {
    ui("Saving Agent Lab settings...", "Updating preferred voice-agent behavior.");
    await api("/api/nitivox/settings", {
      method: "PUT",
      body: JSON.stringify({
        preferredLanguage: els.labLanguage.value,
        bodyDoubleRole: els.labRole.value,
        ghostModeEnabled: els.ghostToggle.checked,
        ambientMonitoringEnabled: els.ambientToggle.checked,
        telegramCommandCenterEnabled: true
      })
    });
    ui("Agent Lab settings saved.", "NitiVox will use the updated defaults in future calls.", "ok");
    await loadSettings();
  } catch (err) {
    ui("Could not save Agent Lab settings.", err.message, "error");
  }
});

els.logoutBtn?.addEventListener("click", async () => {
  try { await api("/api/auth/logout", { method: "POST" }); } catch {}
  clearToken();
  window.location.href = "/login";
});

loadSettings().catch((err) => ui("Agent Lab failed to load.", err.message, "error"));
