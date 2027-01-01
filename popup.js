// --- 1. CONFIGURATION ---
const GOOGLE_CLIENT_ID =
  "117203639682-hb4fbbae75d5tbr92bivniste0b7t5g4.apps.googleusercontent.com";
const DISCORD_CLIENT_ID = "1476280881604984922";
if (typeof chrome === "undefined" || !chrome.extension) {
  window.chrome = window.browser;
}
const DEBUG = false; // set true for development / support
// --- 2. GLOBAL STATE ---
let page2SubStep = "ID";
let isDirty = false;
let currentSetupPage = null;
let googleInitialized = false;
let googleWasConnected = null;

// --- 3. LIFECYCLE DEFINITION (Fixes ReferenceError) ---
// --- 3. UPDATED LIFECYCLE DEFINITION ---
const lifecycle = {
  // Page 2: Google Account Linking (pGoogle)
  pGoogle: () => {
    if (DEBUG) console.log("LIFECYCLE: Entering Step 2 (Google)");
    if (typeof checkGoogleStatus === "function") {
      checkGoogleStatus();
    }
  },

  // Page 3: Setup summary (and redirect reason from boot/preflight)
  p3: () => {
    if (DEBUG) console.log("LIFECYCLE: Entering Step 3 (Discord)");
    if (typeof checkDiscordStatus === "function") checkDiscordStatus();
    if (typeof updateSummaryBox === "function") updateSummaryBox();
    // Show redirect reason from boot or preflight invalidation, then clear; when script missing, ensure deploy button is "Create Script"
    chrome.storage.local.get(["dashboardRedirectReason"], (data) => {
      const banner = document.getElementById("dashboard-redirect-reason");
      const reason = data.dashboardRedirectReason;
      if (banner) {
        banner.classList.remove("summary-redirect-reason--warning");
        if (reason) {
          if (reason === "Authorization Required") {
            banner.textContent = "Authorization Required";
            banner.classList.add("summary-redirect-reason--warning");
          } else if (reason === "Automation Script Missing") {
            banner.textContent = "Automation Script Missing";
          } else {
            banner.textContent = "Connection problem. Check your connection.";
          }
          banner.classList.remove("hidden-success");
        } else {
          banner.textContent = "";
          banner.classList.add("hidden-success");
        }
      }
      if (reason === "Automation Script Missing" || reason === "Authorization Required") {
        const deployBtn = document.getElementById("deploy-btn");
        if (deployBtn) {
          deployBtn.innerText = "Create Script & Open Google Tab";
          deployBtn.dataset.action = "sync";
        }
      }
      chrome.storage.local.remove("dashboardRedirectReason");
    });
    // Activation vs Finish state: replace activation block with Finish card when script created and auth pending
    chrome.storage.local.get(["googleAuthPending", "savedScriptId", "privateProject"], (data) => {
      if (data.googleAuthPending && data.privateProject?.url) {
        if (typeof updateSummaryPageState === "function") updateSummaryPageState("finish");
        const scriptLink = document.getElementById("finish-open-script-drive");
        if (scriptLink && data.savedScriptId) {
          scriptLink.href = `https://script.google.com/home/projects/${data.savedScriptId}/edit`;
          scriptLink.classList.remove("hidden-success");
        }
      } else {
        if (typeof updateSummaryPageState === "function") updateSummaryPageState("activation");
      }
    });
  },

  // Page 4: Final Sub-view / Confirmation (restore ID vs Webhook sub-step from storage)
  p2: () => {
    if (DEBUG) console.log("LIFECYCLE: Entering Final Setup");
    chrome.storage.local.get(["page2SubStep"], (data) => {
      if (data.page2SubStep === "WEBHOOK") page2SubStep = "WEBHOOK";
      else page2SubStep = "ID";
      if (typeof updatePage2SubView === "function") updatePage2SubView();
    });
  },

  // Dashboard: Main App View
  pDashboard: () => {
    if (DEBUG) console.log("LIFECYCLE: Entering Dashboard");
    if (typeof checkTokenHealth === "function") checkTokenHealth();
    chrome.storage.local.get(
      ["lastSyncTime", "savedClaimTime", "preferredClaimTime", "scheduledDeploymentId", "privateProject"],
      (data) => {
        if (typeof updateDashboardTime === "function") {
          updateDashboardTime(data.lastSyncTime);
        }
        if (typeof updateDashboardAutomationUI === "function") {
          const confirmed = data.scheduledDeploymentId && data.scheduledDeploymentId === data.privateProject?.deploymentId;
          updateDashboardAutomationUI(confirmed ? data.savedClaimTime : null,
            data.preferredClaimTime || data.savedClaimTime);
        }
      },
    );
  },

  // Settings: integration & account management
  pSettings: () => {
    if (typeof refreshSettingsUI === "function") refreshSettingsUI();
  },
};

// --- 4. CORE UTILITIES ---

const handleExit = () => {
  if (isDirty) {
    const webhookVal = document.getElementById("webhook")?.value.trim();
    const nicknameVal = document
      .getElementById("account-nickname")
      ?.value.trim();

    const newData = {};
    if (webhookVal !== undefined) newData.webhookUrl = webhookVal;
    if (nicknameVal !== undefined) newData.accountNickname = nicknameVal;

    chrome.storage.local.set(newData, () => {
      // ... silent sync logic
    });

    isDirty = false;
  }
  showPage("pDashboard");
};
let lastKnownStatus = null; // Track the previous state globally

// Helper to keep code clean
const updateStatus = (textEl, btnEl, msg, color, disabled) => {
  if (textEl) {
    textEl.innerText = msg;
    textEl.style.color = color;
  }
  if (btnEl) {
    btnEl.disabled = disabled;
    btnEl.style.opacity = disabled ? "0.3" : "1";
    if (disabled) btnEl.classList.remove("btn-active");
    else btnEl.classList.add("btn-active");
  }
};

const UI_PAGES = {
  p1: "page-1",
  pGoogle: "page-google",
  p2: "page-2",
  p3: "page-3",
  pDashboard: "page-dashboard",
  pSettings: "page-settings",
};

// Accept deployed Apps Script web apps only, never editor, /dev or redirect URLs.
function isForgeFieldWebApp(url, deploymentId) {
  if (typeof url !== "string") return false;
  const match = /^https:\/\/script\.google\.com\/(?:macros|a\/macros\/[a-z0-9.-]+)\/s\/([a-zA-Z0-9_-]+)\/exec$/.exec(url);
  return !!match && (deploymentId === undefined || match[1] === deploymentId);
}

function privateWebApp(scriptId, deployment) {
  const id = deployment?.deploymentId;
  const app = deployment?.entryPoints?.find(entry => entry.webApp)?.webApp;
  const config = app?.entryPointConfig;
  if (!id || !isForgeFieldWebApp(app?.url, id) ||
      config?.access !== "MYSELF" || config.executeAs !== "USER_DEPLOYING") {
    throw new Error("Google did not confirm a private ForgeField web app. Check Manage deployments in Apps Script.");
  }
  return { scriptId, deploymentId: id, url: app.url };
}

// Derive whether automation is fully active (script + web app + authorization)
const deriveAutomationState = (data) => {
  const hasWebApp = !!data.webAppUrl;
  const hasScript = !!data.savedScriptId;
  const authorized = data.googleWebAppAuthorized === true;
  return { automationActive: hasWebApp && hasScript && authorized };
};

// Short-lived preflight cache so "Open Dashboard" and in-popup navigation don't re-fetch every time
const PREFLIGHT_CACHE_MS = 45 * 1000; // 45 seconds
let lastPreflightOk = { url: null, at: 0 };

// Preflight: GET webAppUrl to verify script exists and (optionally) auth state
const preflightWebApp = async (webAppUrl) => {
  if (!isForgeFieldWebApp(webAppUrl)) return { ok: false, error: "invalid" };
  if (lastPreflightOk.url === webAppUrl && (Date.now() - lastPreflightOk.at) < PREFLIGHT_CACHE_MS) {
    return { ok: true };
  }
  try {
    const res = await fetch(webAppUrl + "?check=1", { credentials: "include", cache: "no-store" });
    if (!res.ok) return { ok: false, status: res.status };
    // Google can return a sign-in or consent page with HTTP 200.
    const info = await res.json().catch(() => null);
    if (info?.app !== "ForgeField" || info.version !== 2 || info.status !== "authorized") {
      return { ok: false, status: 401 };
    }
    lastPreflightOk = { url: webAppUrl, at: Date.now() };
    return { ok: true };
  } catch (e) {
    if (DEBUG) console.warn("preflightWebApp error:", e);
    return { ok: false, error: "network" };
  }
};

// Handle preflight result: on 404/410 clear script state; on 401/403 optionally allow (e.g. open auth tab)
const handlePreflightResult = (result, onSuccess, opts = {}) => {
  const allowAuthTab = !!opts.allowAuthTab;
  if (result.ok) {
    onSuccess();
    return;
  }
  lastPreflightOk = { url: null, at: 0 }; // invalidate cache on any failure
  if (result.status === 404 || result.status === 410) {
    chrome.storage.local.remove(["webAppUrl", "savedScriptId", "lastSyncedSnapshot"], () => {
      chrome.storage.local.set({ dashboardRedirectReason: "Automation Script Missing" }, () => {
        showPage("p3");
      });
    });
    return;
  }
  if (result.status === 401 || result.status === 403) {
    if (allowAuthTab) {
      onSuccess();
      return;
    }
    chrome.storage.local.set({ googleWebAppAuthorized: false, googleAuthPending: true, dashboardRedirectReason: "Authorization Required" }, () => {
      showPage("p3");
    });
    return;
  }
  // network or other error — non-destructive warning, route to Setup
  chrome.storage.local.set({ dashboardRedirectReason: "Connection problem" }, () => {
    showPage("p3");
  });
  alert("Can't verify the automation script right now. Check your connection and try again.");
};

// Internal: apply page display (progress, hide/show, lifecycle, persist). Used by showPage.
const applyPageDisplay = (id) => {
  const targetId = UI_PAGES[id] || id;
  const targetElement = document.getElementById(targetId);
  if (!targetElement) return;

  currentSetupPage = id;

  const progressContainer = document.querySelector(".progress-container");
  const progressFill = document.getElementById("progress-fill");
  const progressPercent = document.getElementById("progress-percent");
  const progressLabel = document.getElementById("progress-label");
  const isDashboard = targetId === "page-dashboard";
  const isSettings = targetId === "page-settings";

    if (progressContainer) {
      progressContainer.style.display = (isDashboard || isSettings) ? "none" : "block";
      const progressMap = {
        p1: { pct: "25%", text: "Step 1 of 4 • SKPORT" },
        pGoogle: { pct: "50%", text: "Step 2 of 4 • Google" },
        p2: { pct: "75%", text: "Step 3 of 4 • Connect Discord" },
        p3: { pct: "100%", text: "Connections Complete" },
      };
      if (progressMap[id]) {
        progressFill.style.width = progressMap[id].pct;
        progressPercent.innerText = progressMap[id].pct;
        progressLabel.innerText = progressMap[id].text;
      }
      progressContainer.classList.toggle("progress-complete", id === "p3");
    }

  document.querySelectorAll(".setup-page, .page").forEach((p) => {
    p.style.display = "none";
  });
  targetElement.style.display = "flex";
  syncGameSession();
  if (lifecycle[id]) lifecycle[id]();
  // Don't persist Settings as lastPage so reopening popup shows Dashboard
  if (id !== "pSettings") chrome.storage.local.set({ lastPage: id });
};

const showPage = (id) => {
  if (id === "pDashboard") {
    chrome.storage.local.get(["webAppUrl", "savedScriptId", "googleWebAppAuthorized"], async (data) => {
      if (!deriveAutomationState(data).automationActive) {
        showPage("p3");
        return;
      }
      const result = await preflightWebApp(data.webAppUrl);
      handlePreflightResult(result, () => applyPageDisplay("pDashboard"), {});
    });
    return;
  }
  applyPageDisplay(id);
};

// Helper: go to dashboard only when automation is active; otherwise send user to Setup (p3)
const goToDashboardIfActive = () => {
  chrome.storage.local.get(["webAppUrl", "savedScriptId", "googleWebAppAuthorized"], (data) => {
    const { automationActive } = deriveAutomationState(data);
    if (automationActive) {
      showPage("pDashboard");
    } else {
      showPage("p3");
    }
  });
};

// --- 5. INITIALIZATION ---

document.addEventListener("DOMContentLoaded", () => {
  // Deterministic boot: do NOT render lastPage immediately. Loading shell is shown via .boot-state in CSS.
  const container = document.querySelector(".container");
  const progressContainer = document.querySelector(".progress-container");

  const reveal = (pageId) => {
    if (container) container.classList.remove("boot-state");
    if (progressContainer) progressContainer.style.display = pageId === "pDashboard" ? "none" : "block";
  };

  chrome.storage.local.get(
    ["lastPage", "setupComplete", "webAppUrl", "savedScriptId", "googleWebAppAuthorized"],
    (data) => {
      const { automationActive } = deriveAutomationState(data);

      if (automationActive) {
        // Optimistic: show dashboard immediately; verify in background and redirect only if preflight fails
        applyPageDisplay("pDashboard");
        reveal("pDashboard");
        preflightWebApp(data.webAppUrl).then((result) => {
          if (!result.ok) {
            handlePreflightResult(result, () => {}, {});
            reveal("p3");
          }
        });
        return;
      }

      const pageToLoad = data.lastPage || (data.setupComplete ? "pDashboard" : "p1");
      const safePage = pageToLoad === "pDashboard" ? "p3" : pageToLoad;
      if (DEBUG) console.log("Restoring session to:", safePage);
      showPage(safePage);
      reveal(safePage);
    },
  );

  // 1. Initial UI References
  const discordIdInput = document.getElementById("discordId");
  const webhookInput = document.getElementById("webhook");
  const nickInput = document.getElementById("account-nickname");
  const toggle = document.getElementById("discord-toggle");
  const btnDone = document.getElementById("btn-done");
  const claimOnceBtn = document.getElementById("btn-run-test");
  const enableAutoBtn = document.getElementById("btn-save-automation");

  // 2. Initial UI Setup & State Recovery
  chrome.storage.local.get(
    [
      "savedScriptId",
      "lastPage",
      "discordId",
      "webhookUrl",
      "accountNickname",
      "notifyEnabled",
      "googleToken",
    ],
    (data) => {
      // Populate fields from storage
      if (data.discordId && discordIdInput)
        discordIdInput.value = data.discordId;
      if (data.webhookUrl && webhookInput) webhookInput.value = data.webhookUrl;
      if (data.accountNickname && nickInput)
        nickInput.value = data.accountNickname;

      if (toggle) {
        toggle.checked = data.notifyEnabled !== false;
        toggle.onchange = () => {
          chrome.storage.local.set({ notifyEnabled: toggle.checked });
          if (typeof updatePage2SubView === "function") updatePage2SubView();
        };
      }

      // Rename buttons to "Confirm" immediately on load
      document
        .querySelectorAll(".btn-exit-settings, #btn-done")
        .forEach((btn) => {
          btn.innerText = "Confirm";
        });

      // Trigger initial health and session checks
      if (typeof checkTokenHealth === "function") checkTokenHealth();
      if (typeof updatePage2SubView === "function") updatePage2SubView();
    },
  );

  // 3. Global Input Change Logic (Rename & Unlock)
  document.querySelectorAll("input, select").forEach((el) => {
    el.addEventListener("input", () => {
      isDirty = true;
      document
        .querySelectorAll(".btn-exit-settings, #btn-done")
        .forEach((btn) => {
          btn.innerText = "Confirm";
          btn.removeAttribute("disabled");
          btn.disabled = false;
          btn.style.opacity = "1";
          btn.classList.add("btn-active");
        });
    });
  });

  // 4. Navigation Listeners
  const btnRedeploy = document.getElementById("btn-redeploy");
  if (btnRedeploy) {
    btnRedeploy.onclick = () => showPage("pSettings");
  }

  const skportContinue = document.getElementById("skport-continue-btn");
  if (skportContinue) {
    skportContinue.onclick = () => {
      if (!skportContinue.disabled) showPage("pGoogle");
    };
  }

  const googleContinue = document.getElementById("google-continue-btn");
  if (googleContinue) {
    googleContinue.onclick = () => {
      if (!googleContinue.disabled) showPage("p2");
    };
  }

  const backTo1 = document.getElementById("back-to-1-from-google");
  if (backTo1) {
    backTo1.onclick = () => showPage("p1");
  }

  if (btnDone) {
    btnDone.onclick = () => goToDashboardIfActive();
  }
// --- NEW: Navigation for Page 4 (Final Deploy) back to Page 3 ---
const backToDiscord = document.getElementById("back-from-3");
if (backToDiscord) {
  backToDiscord.onclick = () => showPage("p2");
}

  // Settings: Back to Dashboard
  const settingsBackBtn = document.getElementById("settings-back-to-dashboard");
  if (settingsBackBtn) settingsBackBtn.onclick = () => showPage("pDashboard");

  // Settings: SKPORT Disconnect (clear stored session)
  const settingsSkportDisconnect = document.getElementById("settings-skport-disconnect");
  if (settingsSkportDisconnect) {
    settingsSkportDisconnect.onclick = () => {
      if (!confirm("Clear SKPORT session? You can reconnect by opening SKPORT in a tab.")) return;
      chrome.storage.local.remove(["cred", "skGameRole"], () => {
        if (typeof syncGameSession === "function") syncGameSession();
        if (typeof refreshSettingsUI === "function") refreshSettingsUI();
      });
    };
  }

  // Settings: Google Reauthorize & Disconnect
  const settingsGoogleReauth = document.getElementById("settings-google-reauthorize");
  const settingsGoogleDisconnect = document.getElementById("settings-google-disconnect");
  if (settingsGoogleReauth) settingsGoogleReauth.onclick = () => { if (typeof handleGoogleAuth === "function") handleGoogleAuth(); };
  if (settingsGoogleDisconnect) {
    settingsGoogleDisconnect.onclick = () => {
      if (!confirm("Disconnect Google? You will need to reauthorize to use the script.")) return;
      if (typeof handleGoogleSignOut === "function") handleGoogleSignOut();
      if (typeof refreshSettingsUI === "function") refreshSettingsUI();
    };
  }

  // Settings: Discord fields persist to storage
  const settingsWebhook = document.getElementById("settings-webhook");
  const settingsNickname = document.getElementById("settings-nickname");
  const settingsNotifyToggle = document.getElementById("settings-notify-toggle");
  if (settingsWebhook) {
    settingsWebhook.addEventListener("input", () => {
      const v = settingsWebhook.value.trim();
      if (v.startsWith("https://discord.com/api/webhooks/")) chrome.storage.local.set({ webhookUrl: v });
    });
    settingsWebhook.addEventListener("blur", () => chrome.storage.local.set({ webhookUrl: settingsWebhook.value.trim() }));
  }
  if (settingsNickname) {
    settingsNickname.addEventListener("input", () => chrome.storage.local.set({ accountNickname: settingsNickname.value.trim() }));
    settingsNickname.addEventListener("blur", () => chrome.storage.local.set({ accountNickname: settingsNickname.value.trim() }));
  }
  if (settingsNotifyToggle) {
    settingsNotifyToggle.addEventListener("change", () => chrome.storage.local.set({ notifyEnabled: settingsNotifyToggle.checked }));
  }

  // Settings: Discord Disconnect
  const settingsDiscordDisconnect = document.getElementById("settings-discord-disconnect");
  if (settingsDiscordDisconnect) {
    settingsDiscordDisconnect.onclick = () => {
      if (!confirm("Sign out from Discord?")) return;
      if (typeof handleDiscordSignOut === "function") handleDiscordSignOut();
      if (typeof refreshSettingsUI === "function") refreshSettingsUI();
    };
  }

  // Settings: Default claim time
  const settingsClaimTime = document.getElementById("settings-claim-time");
  if (settingsClaimTime) {
    settingsClaimTime.addEventListener("change", () => {
      const v = settingsClaimTime.value || "18:00";
      chrome.storage.local.set({ preferredClaimTime: v });
    });
  }

  // Settings: Reset automation
  const settingsResetAutomation = document.getElementById("settings-reset-automation");
  if (settingsResetAutomation) {
    settingsResetAutomation.onclick = () => {
      if (!confirm("Reset automation? Script link and authorization will be cleared. You can set up again from the setup flow.")) return;
      chrome.storage.local.remove(["webAppUrl", "savedScriptId", "googleWebAppAuthorized", "lastSyncedSnapshot", "dashboardRedirectReason"], () => {
        if (typeof refreshSettingsUI === "function") refreshSettingsUI();
        showPage("p3");
      });
    };
  }

  // Dashboard: clicking expired Google badge opens Settings → Google
  const tokenStatusText = document.getElementById("token-status-text");
  if (tokenStatusText) {
    tokenStatusText.addEventListener("click", () => {
      if (tokenStatusText.getAttribute("data-state") === "warning") {
        showPage("pSettings");
        setTimeout(() => document.getElementById("settings-google")?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 100);
      }
    });
  }

  // 5. Action Handlers (Google, Discord, Automation)
  const googleAuth = document.getElementById("google-auth-btn");
  if (googleAuth) {
    document.getElementById("google-redirect-uri").textContent = chrome.identity.getRedirectURL();
    googleAuth.onclick = () => {
      if (typeof handleGoogleAuth === "function") handleGoogleAuth();
    };
  }

  const discordBtn = document.getElementById("discord-auth-btn");
  if (discordBtn) {
    discordBtn.onclick = () => {
      if (typeof handleDiscordAuth === "function") handleDiscordAuth();
    };
  }

  if (enableAutoBtn) {
    enableAutoBtn.addEventListener("click", async () => {
      const time = document.getElementById("claim-time").value;
      const status = document.getElementById("automation-status");
      if (!/^\d{2}:\d{2}$/.test(time)) {
        status.textContent = "Choose a daily time first.";
        return;
      }
      const [scheduledHour, scheduledMinute] = time.split(":").map(Number);
      enableAutoBtn.disabled = true;
      status.textContent = "Saving schedule…";
      try {
        const { deploymentId } = await sendAutomation("SCHEDULE", { scheduledHour, scheduledMinute });
        await chrome.storage.local.set({
          savedClaimTime: time, preferredClaimTime: time, scheduledDeploymentId: deploymentId,
        });
        updateDashboardAutomationUI(time);
        status.textContent = "Daily schedule saved.";
      } catch (error) {
        status.textContent = error.message;
      } finally {
        checkTokenHealth();
      }
    });
  }
  // 6. Page 2 Navigation (Sub-step logic)
  const nextFrom2 = document.getElementById("next-from-2");
  if (nextFrom2) {
    nextFrom2.onclick = () => {
      const isNotifyEnabled = toggle ? toggle.checked : false;
      if (isNotifyEnabled && page2SubStep === "ID") {
        const idField = document.getElementById("discordId");
        const manualId = idField ? idField.value.trim() : "";
        if (/^\d{17,20}$/.test(manualId)) chrome.storage.local.set({ discordId: manualId });
        page2SubStep = "WEBHOOK";
        chrome.storage.local.set({ page2SubStep: "WEBHOOK" });
        if (typeof updatePage2SubView === "function") updatePage2SubView();
      } else {
        if (page2SubStep === "WEBHOOK") {
          const webhookField = document.getElementById("webhook");
          const nicknameField = document.getElementById("accountNickname");
          const webhookVal = webhookField ? webhookField.value.trim() : "";
          const nicknameVal = nicknameField ? nicknameField.value.trim() : "";
          if (webhookVal) chrome.storage.local.set({ webhookUrl: webhookVal, notifyEnabled: true, accountNickname: nicknameVal || undefined });
        }
        showPage("p3");
      }
    };
  }

  const backFrom2 = document.getElementById("back-from-2");
  if (backFrom2) {
    backFrom2.onclick = () => {
      if (page2SubStep === "WEBHOOK" && toggle && toggle.checked) {
        page2SubStep = "ID";
        chrome.storage.local.set({ page2SubStep: "ID" });
        if (typeof updatePage2SubView === "function") updatePage2SubView();
      } else {
        showPage("pGoogle");
      }
    };
  }

  // Wire Google sign-out link
  const googleSignoutLink = document.getElementById("google-signout-link");
  if (googleSignoutLink) {
    googleSignoutLink.addEventListener("click", (e) => {
      e.preventDefault();
      if (typeof handleGoogleSignOut === "function") handleGoogleSignOut();
    });
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message.action === "SESSION_CLEARED") {
      // Refresh the UI to show disconnected
      syncGameSession(); 
    }
  });
});

// ==========================================
// 1. ACTION HANDLERS
// ==========================================

document.getElementById("btn-skport-login").addEventListener("click", () => openEndfieldTab());

const btnOpenScript = document.getElementById("btn-open-script");
if (btnOpenScript) {
  btnOpenScript.addEventListener("click", () => {
    chrome.storage.local.get(["webAppUrl", "savedScriptId"], async (data) => {
      const scriptId = data.savedScriptId;
      if (!scriptId) {
        alert("Sync to Google Drive first to create the script. Use the setup flow to deploy.");
        return;
      }
      const result = await preflightWebApp(data.webAppUrl);
      handlePreflightResult(result, () => {
        const url = `https://script.google.com/home/projects/${scriptId}/edit`;
        chrome.tabs.create({ url });
      }, {});
    });
  });
}

// Listener kept for backwards compatibility; background no longer auto-sets auth on close
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === "GOOGLE_ACCESS_GRANTED" && typeof checkTokenHealth === "function") {
    checkTokenHealth();
  }
});

// Both dashboard actions use the same private, authenticated JSON endpoint.
async function sendAutomation(action, options = {}) {
  await syncGameSession();
  const data = await chrome.storage.local.get([
    "privateProject", "webAppUrl", "savedScriptId", "googleWebAppAuthorized",
    "cred", "skGameRole", "webhookUrl", "notifyEnabled", "discordId", "accountNickname",
  ]);
  const project = data.privateProject;
  if (!project?.deploymentId || !data.googleWebAppAuthorized ||
      project.url !== data.webAppUrl || project.scriptId !== data.savedScriptId ||
      !isForgeFieldWebApp(project.url, project.deploymentId)) {
    throw new Error("Complete private script setup first.");
  }
  if (!data.cred || !/^3_\d+_\d+$/.test(data.skGameRole)) throw new Error("Reconnect SKPORT.");
  const check = await preflightWebApp(project.url);
  if (!check.ok) {
    handlePreflightResult(check, () => {});
    throw new Error("Couldn’t verify Google access.");
  }
  const notify = data.notifyEnabled === true && !!data.webhookUrl;
  const payload = {
    action, ...options,
    profiles: [{
      cred: data.cred, skGameRole: data.skGameRole, platform: "3", vName: "1.0.0",
      accountNickname: data.accountNickname || "Endmin",
    }],
    discord_notify: notify,
    ...(notify && { discordWebhook: data.webhookUrl, myDiscordID: data.discordId }),
    USER_TIMEZONE: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  };
  const response = await fetch(project.url, {
    method: "POST", credentials: "include", cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.status !== "success") {
    throw new Error(result?.message || result?.data?.[0]?.rewards || "Google did not confirm the action.");
  }
  return { ...result, deploymentId: project.deploymentId };
}

document.getElementById("btn-run-test").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  button.innerText = "Checking…";
  try {
    const result = await sendAutomation("CLAIM");
    button.innerText = result.data?.[0]?.status || "Claim completed";
  } catch (error) {
    button.innerText = "Claim failed";
    alert(error.message);
  } finally {
    setTimeout(() => {
      button.innerText = "Auto-claim Once";
      checkTokenHealth();
    }, 3000);
  }
});

const finishTakeMe = document.getElementById("finish-take-me-to-google");
const finishIveCompleted = document.getElementById("finish-ive-completed");
finishTakeMe.onclick = async () => {
  const { privateProject } = await chrome.storage.local.get("privateProject");
  if (privateProject?.deploymentId && isForgeFieldWebApp(privateProject.url, privateProject.deploymentId)) {
    await chrome.tabs.create({ url: privateProject.url });
  }
};
finishIveCompleted.onclick = async () => {
  const status = document.getElementById("finish-status");
  finishIveCompleted.disabled = true;
  status.textContent = "Checking Google access…";
  try {
    const { privateProject } = await chrome.storage.local.get("privateProject");
    if (!privateProject?.deploymentId || !isForgeFieldWebApp(privateProject.url, privateProject.deploymentId)) {
      throw new Error("Return to setup to reconnect your private script.");
    }
    const result = await preflightWebApp(privateProject.url);
    if (!result.ok) {
      status.textContent = result.error === "network"
        ? "Couldn’t reach the private script. Check your connection and try again."
        : "Open Google with the account that created the script. Finish authorization, then check again.";
      return;
    }
    await chrome.storage.local.set({
      googleWebAppAuthorized: true, googleAuthPending: false, setupComplete: true,
      webAppUrl: privateProject.url, savedScriptId: privateProject.scriptId,
    });
    goToDashboardIfActive();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    finishIveCompleted.disabled = false;
  }
};
const finishBackToSetup = document.getElementById("finish-back-to-setup");
if (finishBackToSetup) {
  finishBackToSetup.addEventListener("click", (e) => {
    e.preventDefault();
    showPage("p2");
  });
}

// ==========================================
// 1. AUTHENTICATION & SIGN OUT
// ==========================================

const handleGoogleSignOut = () => {
  // We don't use removeCachedAuthToken in Firefox/Universal flow
  // as we manage the token manually in storage.
  const keysToRemove = ["googleToken", "savedScriptId", "lastSyncTime", "googleWebAppAuthorized"];

  chrome.storage.local.remove(keysToRemove, () => {
    if (DEBUG) console.log("DEBUG: Signed out from Google.");

    // Update all UI components immediately
    checkGoogleStatus();
    updateStatusUI(false);

    // Optional: Only reload if you need to reset the entire popup state
    // location.reload();

    alert("Signed out successfully.");
  });
};

// ==========================================
// 2. STATUS UI HELPERS
// ==========================================

const toggleDashboardControls = (isDriveValid, isSkportValid, hasWebApp, hasAuthorizedWebApp) => {
  const claimOnceBtn = document.getElementById("btn-run-test"); // Your "Auto-Claim Once" ID
  const enableAutoBtn = document.getElementById("btn-save-automation"); // Your "Enable" ID

  // Auto-claim and Daily require Google Access to be granted first (flag set when user closes the permission tab)
  const canOperate = isDriveValid && isSkportValid && !!hasWebApp && !!hasAuthorizedWebApp;

  [claimOnceBtn, enableAutoBtn].forEach((btn) => {
    if (btn) {
      btn.disabled = !canOperate;
      btn.style.opacity = canOperate ? "1" : "0.3";
      btn.style.cursor = canOperate ? "pointer" : "not-allowed";

      // If disabled, remove the bright yellow styling
      if (!canOperate) {
        btn.classList.remove("btn-active");
      } else {
        btn.classList.add("btn-active");
      }
    }
  });
};

const updateStatusUI = (isValid) => {
  const text = document.getElementById("token-status-text");
  if (text) {
    text.innerText = isValid ? "Cloud Active" : "Token Expired / Missing";
    text.setAttribute("data-state", isValid ? "success" : "warning");
    text.style.cursor = isValid ? "default" : "pointer";
    text.title = isValid ? "" : "Token expired — click to open Settings";
  }
  const settingsPill = document.getElementById("settings-google-pill");
  const settingsHint = document.getElementById("settings-google-hint");
  const settingsReauth = document.getElementById("settings-google-reauthorize");
  if (settingsPill) {
    settingsPill.innerText = isValid ? "Connected" : "Token expired";
    settingsPill.setAttribute("data-state", isValid ? "success" : "warning");
  }
  if (settingsHint) settingsHint.classList.toggle("hidden", isValid);
  if (settingsReauth) settingsReauth.style.display = isValid ? "none" : "";
};

const checkTokenHealth = async () => {
  chrome.storage.local.get(
    ["googleToken", "savedScriptId", "cred", "skGameRole", "webAppUrl", "googleWebAppAuthorized"],
    async (data) => {
      let isDriveValid = false;

      // 1. Check Google Drive Health
      if (!data.googleToken) {
        updateStatusUI(false);
        isDriveValid = false;
      } else {
        try {
          const resp = await fetch(
            `https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${data.googleToken}`,
          );
          if (resp.status === 400) {
            if (DEBUG) console.warn("Token is invalid or expired. Cleaning up...");
            chrome.storage.local.remove("googleToken", () => {
              if (typeof checkGoogleStatus === "function") checkGoogleStatus();
            });
            updateStatusUI(false);
            isDriveValid = false;
          } else {
            isDriveValid = resp.ok;
            updateStatusUI(resp.ok);
          }
        } catch (err) {
          if (DEBUG) console.error("Health check network error:", err);
          // On network error, assume previous state or false to be safe
        }
      }

      // 2. Check SKPORT Health
      const isSkportValid = !!(data.cred && data.skGameRole);

      // 3. Web app URL + user has completed Google Access
      const hasWebApp = !!data.webAppUrl;
      const hasAuthorizedWebApp = !!data.googleWebAppAuthorized;
      const { automationActive } = deriveAutomationState(data);

      // If dashboard is visible but automation is no longer active, send user back to Setup
      const dashboardEl = document.getElementById("page-dashboard");
      if (dashboardEl && dashboardEl.style.display !== "none" && !automationActive) {
        showPage("p3");
        return;
      }

      // 4. Update Dashboard Button States — all required; Auto-claim and Daily stay disabled until access is granted
      const canOperate = isDriveValid && isSkportValid && hasWebApp && hasAuthorizedWebApp;

      const claimOnceBtn = document.getElementById("btn-run-test");
      const enableAutoBtn = document.getElementById("btn-save-automation");

      [claimOnceBtn, enableAutoBtn].forEach((btn) => {
        if (btn) {
          btn.disabled = !canOperate;
          btn.style.opacity = canOperate ? "1" : "0.3";
          btn.style.cursor = canOperate ? "pointer" : "not-allowed";

          if (canOperate) {
            btn.classList.add("btn-active");
          } else {
            btn.classList.remove("btn-active");
          }
        }
      });

      const viewScriptBtn = document.getElementById("btn-open-script");
      if (viewScriptBtn) {
        const hasScript = !!data.savedScriptId;
        viewScriptBtn.disabled = !hasScript;
        viewScriptBtn.style.opacity = hasScript ? "1" : "0.3";
        viewScriptBtn.style.cursor = hasScript ? "pointer" : "not-allowed";
      }
    },
  );
};

const checkGoogleStatus = () => {
  chrome.storage.local.get(["googleToken"], (data) => {
    const connectedBlock = document.getElementById("google-connected-block");
    const connectWrap = document.getElementById("google-connect-wrap");
    const continueBtn = document.getElementById("google-continue-btn");
    const pill = document.getElementById("page-google-stat");
    const descDisconnected = document.getElementById("setup-google-desc-disconnected");
    const descConnected = document.getElementById("setup-google-desc-connected");

    const isConnected = !!data.googleToken;

    if (continueBtn) {
      // The toolbar popup normally closes while Google is foregrounded.
      // A reopened popup must let the user continue with an existing grant.
      continueBtn.style.display = isConnected ? "" : "none";
      continueBtn.disabled = !isConnected;
      continueBtn.style.opacity = isConnected ? "1" : "0.45";
    }

    if (!googleInitialized) {
      googleWasConnected = isConnected;
      googleInitialized = true;
    } else {
      const justConnected = !googleWasConnected && isConnected;
      googleWasConnected = isConnected;
      if (
        justConnected &&
        typeof currentSetupPage !== "undefined" &&
        currentSetupPage === "pGoogle" &&
        typeof showPage === "function"
      ) {
        setTimeout(() => {
          if (currentSetupPage === "pGoogle") showPage("p2");
        }, 1000);
      }
    }

    if (isConnected) {
      if (connectedBlock) connectedBlock.classList.remove("hidden");
      if (connectWrap) connectWrap.classList.add("hidden");
      if (descDisconnected) descDisconnected.classList.add("hidden");
      if (descConnected) descConnected.classList.remove("hidden");
      if (pill) {
        pill.textContent = "Connected";
        pill.setAttribute("data-state", "success");
      }
      if (typeof checkTokenHealth === "function") checkTokenHealth();
    } else {
      if (connectedBlock) connectedBlock.classList.add("hidden");
      if (connectWrap) connectWrap.classList.remove("hidden");
      if (descDisconnected) descDisconnected.classList.remove("hidden");
      if (descConnected) descConnected.classList.add("hidden");
      if (pill) {
        pill.textContent = "Not connected";
        pill.setAttribute("data-state", "warning");
      }
      if (typeof updateStatusUI === "function") updateStatusUI(false);
    }
  });
};

const refreshSettingsUI = () => {
  chrome.storage.local.get(
    ["cred", "skGameRole", "googleToken", "webhookUrl", "accountNickname", "notifyEnabled", "discordId", "savedClaimTime", "preferredClaimTime"],
    (data) => {
      const skportPill = document.getElementById("settings-skport-pill");
      const isSkport = !!(data.cred && data.cred !== "PENDING" && data.skGameRole && data.skGameRole.length > 5);
      if (skportPill) {
        skportPill.innerText = isSkport ? "Connected" : "Disconnected";
        skportPill.setAttribute("data-state", isSkport ? "success" : "warning");
      }

      if (typeof checkTokenHealth === "function") checkTokenHealth();

      const discordPill = document.getElementById("settings-discord-pill");
      const hasWebhook = !!(data.webhookUrl && data.webhookUrl.startsWith("https://discord.com/api/webhooks/"));
      const hasId = /^\d{17,20}$/.test((data.discordId || "").trim());
      const discordReady = hasWebhook || (data.notifyEnabled !== false && hasId);
      if (discordPill) {
        discordPill.innerText = discordReady ? "Connected" : "Not connected";
        discordPill.setAttribute("data-state", discordReady ? "success" : "warning");
      }

      const webhookInput = document.getElementById("settings-webhook");
      const nicknameInput = document.getElementById("settings-nickname");
      const notifyToggle = document.getElementById("settings-notify-toggle");
      if (webhookInput) webhookInput.value = data.webhookUrl || "";
      if (nicknameInput) nicknameInput.value = data.accountNickname || "";
      if (notifyToggle) notifyToggle.checked = data.notifyEnabled !== false;

      const claimTimeInput = document.getElementById("settings-claim-time");
      if (claimTimeInput) claimTimeInput.value = data.preferredClaimTime || data.savedClaimTime || "18:00";
    },
  );
};

// ==========================================
// 3. UTILITY FUNCTIONS
// ==========================================

const formatTimeSince = (timestamp) => {
  if (!timestamp) return "Never";
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return "Just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(timestamp).toLocaleDateString();
};

const updateDashboardTime = (timestamp) => {
  const timeEl = document.getElementById("last-sync-time");
  if (timeEl) timeEl.innerText = formatTimeSince(timestamp);
};

const updateDashboardAutomationUI = (savedClaimTime, preferredClaimTime) => {
  const scheduleEl = document.getElementById("automation-schedule-text");
  const btn = document.getElementById("btn-save-automation");
  const timeInput = document.getElementById("claim-time");
  if (timeInput) timeInput.value = preferredClaimTime || savedClaimTime || "18:00";
  if (scheduleEl) scheduleEl.textContent = savedClaimTime
    ? `Daily schedule saved for around ${savedClaimTime}` : "No confirmed schedule for this script.";
  if (btn) {
    if (savedClaimTime) {
      btn.textContent = "Update";
      btn.classList.add("is-enabled");
    } else {
      btn.textContent = "Save schedule";
      btn.classList.remove("is-enabled");
    }
  }
};

function setViewMode(mode) {
  const deployControls = document.getElementById("deploy-controls");
  const successMessage = document.getElementById("success-message");
  const deployBtn = document.getElementById("deploy-btn");

  if (mode === "settings") {
    if (deployControls) deployControls.style.display = "flex";
    if (successMessage) successMessage.classList.add("hidden-success");
    if (deployBtn) {
      deployBtn.innerText = "Update";
      deployBtn.className = "btn-dashboard-primary setup-footer-primary";
      deployBtn.dataset.action = "sync";
    }
  } else {
    if (deployControls) deployControls.style.display = "flex";
    if (successMessage) successMessage.classList.remove("hidden-success");
    if (deployBtn) {
      deployBtn.innerText = "Open Dashboard";
      deployBtn.className = "btn-dashboard-primary setup-footer-primary";
      deployBtn.dataset.action = "dashboard";
    }
  }
}

// ==========================================
// 4. INTERVAL REFRESHERS
// ==========================================

setInterval(checkTokenHealth, 30000);
const updateProgressBar = (manualId = null, manualWebhook = null) => {
  chrome.storage.local.get(
    ["skGameRole", "googleToken", "notifyEnabled", "discordId", "webhookUrl"],
    (data) => {
      let progress = 0;
      // Priority: Manual Input > Storage > Empty String
      const currentId = manualId !== null ? manualId : data.discordId || "";
      const currentWebhook =
        manualWebhook !== null ? manualWebhook : data.webhookUrl || "";

      // 1. Session & Google (50%)
      if (data.skGameRole) progress += 25;
      if (data.googleToken) progress += 25;

      // 2. Discord Configuration (50%)
      if (data.notifyEnabled === false) {
        // If notifications are off, they get full progress for this section
        progress += 50;
      } else {
        const hasValidId = /^\d{17,20}$/.test(currentId);
        const hasValidWebhook = currentWebhook.startsWith(
          "https://discord.com/api/webhooks/",
        );

        if (hasValidId) progress += 25;
        if (hasValidWebhook) progress += 25;
      }

      // --- Update DOM ---
      const fill = document.getElementById("progress-fill");
      const perc = document.getElementById("progress-percent");
      const label = document.getElementById("progress-label");

      if (fill) fill.style.width = progress + "%";
      if (perc) perc.innerText = progress + "%";
      if (label) {
        if (progress === 100) label.innerText = "Ready to Deploy";
        else if (progress > 0) label.innerText = "Configuring...";
        else label.innerText = "Initializing";
      }
    },
  );
};

function updateSummaryPageState(mode) {
  const setupSection = document.getElementById("summary-setup-section");
  const summaryBar = document.getElementById("summary-summary-bar");
  const activationState = document.getElementById("summary-activation-state");
  const finishPanel = document.getElementById("finish-in-google-panel");
  const deployControls = document.getElementById("deploy-controls");

  if (mode === "finish") {
    if (setupSection) setupSection.classList.add("hidden-success");
    if (summaryBar) {
      const sk = document.getElementById("stat-skport-name");
      const go = document.getElementById("stat-google-name");
      const ds = document.getElementById("stat-discord-id");
      const skEl = document.getElementById("summary-bar-skport");
      const goEl = document.getElementById("summary-bar-google");
      const dsEl = document.getElementById("summary-bar-discord");
      if (skEl) skEl.textContent = sk && sk.textContent === "Connected" ? "SKPORT ✓" : "SKPORT —";
      if (goEl) goEl.textContent = go && go.textContent === "Connected" ? "Google ✓" : "Google —";
      if (dsEl) dsEl.textContent = ds && (ds.textContent === "Enabled" || ds.textContent === "Connected") ? "Discord ✓" : "Discord —";
      summaryBar.classList.remove("hidden-success");
      summaryBar.setAttribute("aria-hidden", "false");
    }
    if (activationState) activationState.classList.add("hidden-success");
    if (finishPanel) finishPanel.classList.remove("hidden-success");
    if (deployControls) deployControls.style.display = "flex";
  } else {
    if (setupSection) setupSection.classList.remove("hidden-success");
    if (summaryBar) {
      summaryBar.classList.add("hidden-success");
      summaryBar.setAttribute("aria-hidden", "true");
    }
    if (activationState) activationState.classList.remove("hidden-success");
    if (finishPanel) finishPanel.classList.add("hidden-success");
    if (deployControls) deployControls.style.display = "flex";
  }
}

const updateSummaryBox = (manualId = null) => {
  chrome.storage.local.get(
    [
      "skGameRole",
      "cred",
      "googleToken",
      "discordUsername",
      "discordId",
      "notifyEnabled",
      "accountNickname",
      "webhookUrl",
      "webAppUrl",
      "savedScriptId",
      "privateProject",
      "googleWebAppAuthorized",
    ],
    (data) => {
      const skEl = document.getElementById("stat-skport-name");
      const googleEl = document.getElementById("stat-google-name");
      const dsEl = document.getElementById("stat-discord-id");
      const niEl = document.getElementById("stat-nickname");
      const deployBtn = document.getElementById("deploy-btn");

      const isSkportReady = data.skGameRole && data.cred && data.cred !== "PENDING";
      const isGoogleReady = !!data.googleToken;
      const discordDisabled = data.notifyEnabled === false;
      const currentId = manualId !== null ? manualId : data.discordId || "";
      const hasDiscordId = currentId.length > 5 || data.discordUsername;

      // 1. SKPORT Connection (status-pill)
      if (skEl) {
        skEl.innerText = isSkportReady ? "Connected" : "Disconnected";
        skEl.setAttribute("data-state", isSkportReady ? "success" : "warning");
      }

      // 2. Google Drive (status-pill): "Connected" for consistency with SKPORT
      if (googleEl) {
        googleEl.innerText = isGoogleReady ? "Connected" : "Disconnected";
        googleEl.setAttribute("data-state", isGoogleReady ? "success" : "warning");
      }

      // 3. Discord Notifications (status-pill)
      if (dsEl) {
        if (discordDisabled) {
          dsEl.innerText = "Disabled";
          dsEl.setAttribute("data-state", "loading");
        } else {
          dsEl.innerText = hasDiscordId ? "Enabled" : "Not set";
          dsEl.setAttribute("data-state", hasDiscordId ? "success" : "warning");
        }
      }

      // 4. In-game username (muted text)
      if (niEl) {
        niEl.innerText = data.accountNickname || "—";
      }

      // Changes to the character or Discord preferences travel with the
      // next request. They never require uploading a new script version.
      if (deployBtn) {
        const ready = deriveAutomationState(data).automationActive;
        deployBtn.disabled = false;
        deployBtn.innerText = ready ? "Open Dashboard" :
          data.privateProject?.scriptId ? "Resume private setup" : "Create Script & Open Google Tab";
        deployBtn.dataset.action = ready ? "dashboard" : "sync";
      }
    },
  );
};

// --- Input Event Listeners ---
document.querySelectorAll("input").forEach((input) => {
  input.addEventListener("input", () => {
    // Using 'input' instead of 'change' for real-time feedback
    isDirty = true;
    const exitBtn = document.getElementById("btn-exit-settings");
    if (exitBtn) exitBtn.innerText = "CONFIRM";
  });
});

// --- 7. AUTH & DEPLOYMENT HANDLERS ---

const handleGoogleAuth = () => {
  if (DEBUG) console.log("DEBUG: Telling background to handle auth...");

  chrome.runtime.sendMessage({ action: "AUTH_GOOGLE" }, (response) => {
    // Check for extension system errors (like the background script being asleep)
    if (chrome.runtime.lastError) {
      document.getElementById("setup-google-desc-disconnected").textContent =
        "Couldn’t reach the extension. Reload ForgeField and try again.";
      return;
    }

    if (response?.status === "success") {
      if (DEBUG) console.log("DEBUG: Auth succeeded!");
      checkGoogleStatus();
    } else {
      document.getElementById("setup-google-desc-disconnected").textContent =
        "Google sign-in didn’t finish. If Google shows redirect_uri_mismatch, check the redirect URI below.";
    }
  });
};
function checkDiscordStatus() {
  chrome.storage.local.get(["discordId", "discordUsername"], (data) => {
    if (typeof updatePage2SubView === "function") updatePage2SubView();
    if (data.discordId && typeof validateDiscordId === "function") validateDiscordId(data.discordId);
  });
}

const handleDiscordAuth = () => {
  if (DEBUG) console.log("DEBUG: Telling background to handle Discord auth...");

  chrome.runtime.sendMessage({ action: "AUTH_DISCORD" }, (response) => {
    if (chrome.runtime.lastError) {
      if (DEBUG) console.error("DEBUG: Discord Connection Error:", chrome.runtime.lastError.message);
      return;
    }

    if (response?.status === "success") {
      if (DEBUG) console.log("DEBUG: Discord Auth succeeded!");
      checkDiscordStatus();
    } else {
      if (DEBUG) console.error("DEBUG: Discord Auth failed:", response?.message);
    }
  });
};
const enableConfirmButton = () => {
  const confirmBtn =
    document.getElementById("btn-done") ||
    document.querySelector(".btn-exit-settings");

  chrome.storage.local.get(["cred", "skGameRole"], (data) => {
    if (data.cred && data.skGameRole && confirmBtn) {
      confirmBtn.removeAttribute("disabled");
      confirmBtn.disabled = false;
      confirmBtn.style.opacity = "1";
      confirmBtn.style.cursor = "pointer";
      confirmBtn.classList.add("btn-active"); // Makes it yellow/highlighted
    }
  });
};

// Call this at the end of your DOMContentLoaded
enableConfirmButton();


async function handleDeploymentFlow() {
  const button = document.getElementById("deploy-btn");
  if (!button || button.disabled) return;
  button.disabled = true;
  button.innerText = "Checking private script…";
  try {
    await syncGameSession();
    const data = await chrome.storage.local.get([
      "googleToken", "cred", "skGameRole", "notifyEnabled", "webhookUrl",
      "accountNickname", "discordId", "privateProject",
    ]);
    if (!data.cred || !/^3_\d+_\d+$/.test(data.skGameRole)) {
      throw new Error("Open Daily Sign-in and reconnect SKPORT first.");
    }
    if (!data.googleToken) throw new Error("Reconnect Google before deploying.");
    if (data.notifyEnabled !== false && !data.webhookUrl) {
      throw new Error("Add a Discord webhook or turn off notifications.");
    }

    // Only the Google grant and this installation's project reference are
    // needed for deployment. No SKPORT or Discord data goes into source.
    const project = await performGoogleDeployment(data.googleToken, data.privateProject);
    if (!project) {
      button.disabled = false;
      button.innerText = "Resume private setup";
      return;
    }
    await chrome.storage.local.set({
      privateProject: project,
      savedScriptId: project.scriptId,
      savedDeploymentId: project.deploymentId,
      webAppUrl: project.url,
      pendingAuthUrl: project.url,
      googleAuthPending: true,
      googleWebAppAuthorized: false,
      setupComplete: false,
      lastSyncTime: Date.now(),
    });
    lastPreflightOk = { url: null, at: 0 };
    showPage("p3");
    await chrome.tabs.create({ url: project.url });
  } catch (error) {
    button.disabled = false;
    button.innerText = "Try again";
    alert("Deployment error — " + error.message);
  }
}
// Deploy button: create/update script & open Google tab, or go back to dashboard when active
const deployBtnEl = document.getElementById("deploy-btn");
if (deployBtnEl) {
  deployBtnEl.onclick = () => {
    if (deployBtnEl.dataset.action === "dashboard") {
      goToDashboardIfActive();
    } else {
      handleDeploymentFlow();
    }
  };
}
const PRIVATE_DEPLOYMENT = "ForgeField private automation";

async function performGoogleDeployment(token, previous) {
  async function request(path, body, method = "POST") {
    const response = await fetch("https://script.googleapis.com/v1/projects" + path, {
      method,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok || result.error) {
      if (response.status === 401) throw new Error("Google sign-in expired. Reconnect Google and retry.");
      const message = result.error?.message || "Apps Script API returned HTTP " + response.status;
      throw new Error(message + (response.status === 403
        ? " Check Apps Script API access at script.google.com/home/usersettings and your Google Cloud project."
        : ""));
    }
    return result;
  }

  // Never update a Drive file discovered by name or reuse a legacy public deployment.
  let { scriptId, deploymentId } = previous || {};
  if (scriptId && deploymentId) {
    const saved = await request("/" + encodeURIComponent(scriptId) + "/deployments/" +
      encodeURIComponent(deploymentId), undefined, "GET");
    if (saved.deploymentId !== deploymentId || saved.deploymentConfig?.description !== PRIVATE_DEPLOYMENT) {
      throw new Error("Google could not verify the saved ForgeField deployment.");
    }
    return privateWebApp(scriptId, saved);
  }
  // An interrupted popup can leave just the script ID saved locally. Look
  // up that project's versioned deployment before writing any new content.
  if (scriptId && !deploymentId) {
    const matches = [];
    let pageToken;
    do {
      const query = pageToken ? "?pageToken=" + encodeURIComponent(pageToken) : "";
      const page = await request("/" + encodeURIComponent(scriptId) + "/deployments" + query, undefined, "GET");
      for (const deployment of page.deployments || []) {
        const config = deployment.deploymentConfig;
        if (config?.description === PRIVATE_DEPLOYMENT && config.versionNumber > 0) {
          matches.push(deployment);
        }
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    if (matches.length) {
      matches.sort((a, b) => b.deploymentConfig.versionNumber - a.deploymentConfig.versionNumber);
      return privateWebApp(scriptId, matches[0]);
    }
    if (!confirm("No completed ForgeField deployment was found. Finish creating it in this private script?")) {
      return null;
    }
  }
  if (!scriptId) {
    const project = await request("", { title: "ForgeField (private)" });
    scriptId = project.scriptId;
    if (!scriptId) throw new Error("Google did not return a script ID.");
    await chrome.storage.local.set({ privateProject: { scriptId } });
  }
  const base = "/" + encodeURIComponent(scriptId);
  const userTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const appsscriptJson = {
    timeZone: userTimeZone,
    runtimeVersion: "V8",
    webapp: { access: "MYSELF", executeAs: "USER_DEPLOYING" },
    oauthScopes: [
      "https://www.googleapis.com/auth/script.external_request",
      "https://www.googleapis.com/auth/script.scriptapp",
    ],
  };

  const scriptCode = `
var SYNCED_USER_TIMEZONE = ${JSON.stringify(userTimeZone)};

function jsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  if (e && e.parameter && e.parameter.check === "1") {
    return jsonResponse({ status: "authorized", app: "ForgeField", version: 2 });
  }
  return HtmlService.createHtmlOutput("<h2>ForgeField is authorized</h2><p>Reopen ForgeField in your toolbar and click Check Authorization.</p>");
}

function doPost(e) {
  try {
    // Reject form submissions and cross-site simple requests.
    if (!e || !e.postData || e.postData.type.split(";")[0] !== "application/json") {
      return jsonResponse({ status: "error", message: "Expected JSON." });
    }
    const config = JSON.parse(e.postData.contents);
    if (!config.profiles || config.profiles.length !== 1 || !config.profiles[0].cred ||
        !/^3_[0-9]+_[0-9]+$/.test(config.profiles[0].skGameRole)) {
      return jsonResponse({ status: "error", message: "Reconnect SKPORT." });
    }
    if (config.discord_notify && !String(config.discordWebhook).startsWith("https://discord.com/api/webhooks/")) {
      return jsonResponse({ status: "error", message: "Check the Discord webhook." });
    }
    if (config.action === "SCHEDULE") {
      return jsonResponse({ status: "success", message: setupDailyTrigger(config) });
    }
    if (config.action !== "CLAIM") return jsonResponse({ status: "error", message: "Unknown action." });
    const results = main(config);
    return jsonResponse({ status: results.every(r => r.success) ? "success" : "error", data: results });
  } catch (err) {
    return jsonResponse({ status: "error", message: "Check the Apps Script execution log." });
  }
}

function main(config) {
  const results = config.profiles.map(autoClaimFunction);
  if (config.discord_notify && config.discordWebhook) postWebhook(results, config);
  return results;
}
function autoClaimFunction({ cred, skGameRole, platform, vName, accountNickname }) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const attendanceUrl = 'https://zonai.skport.com/web/v1/game/endfield/attendance';
    let token = "";
    try { token = refreshToken(cred, platform, vName); } catch (e) {
      token = "";
    }
    const sign = generateSign('/web/v1/game/endfield/attendance', '', timestamp, token, platform, vName);
    const header = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:147.0) Gecko/20100101 Firefox/147.0',
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept-Encoding': 'gzip, deflate, br, zstd',
      'Referer': 'https://game.skport.com/',
      'Content-Type': 'application/json',
      'sk-language': 'en',
      'sk-game-role': skGameRole,
      'cred': cred,
      'platform': platform,
      'vName': vName,
      'timestamp': timestamp,
      'sign': sign,
      'Origin': 'https://game.skport.com',
      'Connection': 'keep-alive',
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-site'
    };
    try {
        const res = UrlFetchApp.fetch(attendanceUrl, { method: 'POST', headers: header, muteHttpExceptions: true });
        const json = JSON.parse(res.getContentText());
        let result = { name: accountNickname, success: false, status: "", rewards: "" };
        if (json.code === 0) {
            result.success = true; result.status = "✅ Success";
            if (json.data && json.data.awardIds) {
                result.rewards = json.data.awardIds.map(award => {
                    const resInfo = json.data.resourceInfoMap ? json.data.resourceInfoMap[award.id] : null;
                    return resInfo ? resInfo.name + " x" + resInfo.count : "Unknown Item";
                }).join('\\n');
            }
        } else if (json.code === 10001) {
            result.success = true; result.status = "👌 Already Claimed"; result.rewards = "Checked in today!";
        } else {
            result.status = "❌ Failed"; result.rewards = json.message || "Unknown error";
        }
        return result;
    } catch (e) { return { name: accountNickname, success: false, status: "💥 Error", rewards: e.message }; }
}

function postWebhook(results, config) {
    const allSuccess = results.every(r => r.success);
    const now = new Date();
    const timeZone = config.USER_TIMEZONE || SYNCED_USER_TIMEZONE || "UTC";
    const timeString = now.toLocaleString("en-US", { timeZone: timeZone });
    const payload = {
        username: "Perlica",
        avatar_url: "https://pbs.twimg.com/profile_images/2027435678036860928/0x2dRYwO_400x400.png",
        embeds: [{
            title: "📡 Endfield Daily Check-in Report",
            color: allSuccess ? 5763719 : 15548997,
            fields: results.map(r => ({ name: "👤 " + r.name, value: "**Status:** " + r.status + "\\n**Rewards:**\\n" + (r.rewards || "None"), inline: true })),
            footer: { text: "Processed at: " + timeString }
        }]
    };
    if (!allSuccess && config.myDiscordID) { payload.content = "<@" + config.myDiscordID + "> Check-in issues!"; }
    UrlFetchApp.fetch(config.discordWebhook, { method: 'POST', contentType: 'application/json', payload: JSON.stringify(payload) });
}

function refreshToken(cred, platform, vName) {
    const refreshUrl = 'https://zonai.skport.com/web/v1/auth/refresh';
    const header = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*',
      'cred': cred,
      'platform': platform,
      'vName': vName,
      'Origin': 'https://game.skport.com',
      'Referer': 'https://game.skport.com/'
    };
    const res = UrlFetchApp.fetch(refreshUrl, { method: 'GET', headers: header, muteHttpExceptions: true });
    const json = JSON.parse(res.getContentText());
    if (json.code === 0 && json.data && json.data.token) return json.data.token;
    throw new Error(json.message || "Auth Error");
}

function generateSign(path, body, timestamp, token, platform, vName) {
    let str = path + body + timestamp;
    const headerJson = '{"platform":"' + platform + '","timestamp":"' + timestamp + '","dId":"","vName":"' + vName + '"}';
    str += headerJson;
    const hmacBytes = Utilities.computeHmacSha256Signature(str, token || '');
    const hmacHex = bytesToHex(hmacBytes);
    const md5Bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, hmacHex);
    return bytesToHex(md5Bytes);
}
function bytesToHex(bytes) {
    return bytes.map(function(b) { return ('0' + (b & 0xFF).toString(16)).slice(-2); }).join('');
}

function setupDailyTrigger(config) {
  const hour = config.scheduledHour;
  const minute = config.scheduledMinute;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 ||
      !Number.isInteger(minute) || minute < 0 || minute > 59) throw new Error("Invalid time.");
  const old = ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "automatedMain");
  ScriptApp.newTrigger("automatedMain").timeBased().everyDays(1).atHour(hour).nearMinute(minute).create();
  PropertiesService.getUserProperties().setProperty("lastConfig", JSON.stringify(config));
  old.forEach(t => ScriptApp.deleteTrigger(t));
  return "Daily schedule saved.";
}

function automatedMain() {
  const saved = PropertiesService.getUserProperties().getProperty("lastConfig");
  if (saved) main(JSON.parse(saved));
}
`;
  await request(base + "/content", { files: [
    { name: "Code", type: "SERVER_JS", source: scriptCode },
    { name: "appsscript", type: "JSON", source: JSON.stringify(appsscriptJson) },
  ] }, "PUT");
  const { versionNumber } = await request(base + "/versions", { description: PRIVATE_DEPLOYMENT });
  if (!versionNumber) throw new Error("Google did not create a script version.");
  const deploymentConfig = { versionNumber, manifestFileName: "appsscript", description: PRIVATE_DEPLOYMENT };
  const deployment = await request(base + "/deployments", deploymentConfig);
  return privateWebApp(scriptId, deployment);
}
// Listen for real-time changes to the connection status
chrome.storage.onChanged.addListener((changes) => {
  if (changes.googleToken && currentSetupPage === "pGoogle") checkGoogleStatus();
  if (changes.skportConnected) {
    if (typeof syncGameSession === "function") syncGameSession();
  }
  if (changes.discordAvatarUrl || changes.discordUsername) {
    if (typeof validateDiscordId === "function") validateDiscordId();
  }
});
