// Read only the character on the official Daily Sign-in page. This function
// runs in the page world, so never pass extension data to it or return the SDK response.
async function readEndfieldRole() {
  if (location.origin !== "https://game.skport.com" || !/^\/endfield\/sign-in\/?$/.test(location.pathname)) {
    return { reason: "page" };
  }

  // The old layout cached a full role. New versions may only cache a bare
  // character ID followed by "::", which contains no server information.
  const cached = localStorage.getItem("APP_CURRENT_ROLE_GAME_ROLE:endfield");
  const legacy = /^3(?:_|::)(\d+)(?:_|::)(\d+)$/.exec(cached || "");
  const api = window.GL_ACCOUNT_SDK?.Role?.API;
  if (!api?.getActiveRoleV2) {
    return legacy ? { role: `3_${legacy[1]}_${legacy[2]}` } : { reason: "loading" };
  }

  let timer;
  try {
    const { serverRole } = await Promise.race([
      api.getActiveRoleV2("ef"),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 8000); }),
    ]) || {};
    if (!serverRole) return { reason: "missing" };
    const { roleId, serverId, nickName, nickname } = serverRole;
    const name = nickName || nickname;
    if (!/^\d+$/.test(roleId) || !/^\d+$/.test(serverId)) return { reason: "missing" };
    if (!name || !document.body.innerText.includes(name)) return { reason: "different" };
    return { role: `3_${roleId}_${serverId}` };
  } catch {
    return { reason: "failed" };
  } finally {
    clearTimeout(timer);
  }
}

const SKPORT_SIGN_IN = "https://game.skport.com/endfield/sign-in";
const skportHelp = {
  page: "Open the Endfield Daily Sign-in page and select your character.",
  login: "Sign in on the Daily Sign-in page, then reopen ForgeField.",
  loading: "Waiting for the Daily Sign-in page to load. If it stays here, refresh that page.",
  missing: "Signed in, but no character was found. Select your character on the Daily Sign-in page.",
  different: "The active character differs from the one on the page. Reselect your character and reopen ForgeField.",
  failed: "Couldn’t read your character. Refresh the Daily Sign-in page and reopen ForgeField.",
  connected: "Your SKPORT session and character are connected.",
};

let skportWasLive = false;
let skportSync = null;

async function findEndfieldTab() {
  const tabs = await chrome.tabs.query({ url: SKPORT_SIGN_IN + "*", currentWindow: true });
  const matches = tabs.filter(t => t.id != null && /^https:\/\/game\.skport\.com\/endfield\/sign-in\/?(?:[?#]|$)/.test(t.url));
  return matches.find(t => t.active) || matches[0];
}

async function openEndfieldTab() {
  const tab = await findEndfieldTab();
  if (tab) await chrome.tabs.update(tab.id, { active: true });
  else await chrome.tabs.create({ url: SKPORT_SIGN_IN });
}

function renderSkport(state, data) {
  const live = state === "connected";
  const label = live ? "Connected" : "Disconnected";
  const help = document.getElementById("skport-help");
  help.textContent = skportHelp[state] || skportHelp.failed;
  for (const id of ["page1-stat-skport-name", "stat-skport-name", "dashboard-stat-skport-name", "settings-skport-pill"]) {
    const pill = document.getElementById(id);
    if (!pill) continue;
    pill.innerText = label;
    pill.setAttribute("data-state", live ? "success" : "warning");
  }
  const login = document.getElementById("btn-skport-login");
  login.closest(".setup-connect-block")?.classList.toggle("hidden", live);
  const title = login.querySelector(".skport-btn-text");
  if (title) title.textContent = state === "page" || state === "login" ? "Sign in to SKPORT" : "Open Daily Sign-in";
  document.getElementById("skport-connected-state").classList.toggle("hidden", !live);
  const next = document.getElementById("skport-continue-btn");
  next.disabled = !live;
  const footer = next.closest(".setup-page-footer");
  if (footer) footer.style.display = live ? "" : "none";
  toggleDashboardControls(!!data.googleToken, live, !!data.webAppUrl, !!data.googleWebAppAuthorized);

  const changed = skportWasLive !== live;
  skportWasLive = live;
  if (changed && live && currentSetupPage === "p1") {
    setTimeout(() => {
      if (currentSetupPage === "p1" && skportWasLive) showPage("pGoogle");
    }, 700);
  } else if (changed && !live && currentSetupPage !== "p1") {
    showPage("p1");
  }
}

async function checkEndfieldSession() {
  const data = await chrome.storage.local.get(["cred", "skGameRole", "googleToken", "webAppUrl", "googleWebAppAuthorized"]);
  const cookie = () => chrome.cookies.get({ url: SKPORT_SIGN_IN, name: "SK_OAUTH_CRED_KEY" });
  const cred = (await cookie())?.value;
  const validRole = role => typeof role === "string" && /^3_\d+_\d+$/.test(role);
  if (cred && cred === data.cred && validRole(data.skGameRole)) {
    return renderSkport("connected", data);
  }

  // Never reuse one account's role with a different login.
  if (data.skGameRole || data.cred) await chrome.storage.local.remove(["cred", "skGameRole"]);
  if (!cred) return renderSkport("login", data);
  const tab = await findEndfieldTab();
  if (!tab) return renderSkport("page", data);
  if (tab.status === "loading") return renderSkport("loading", data);
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    func: readEndfieldRole,
  });
  const { role, reason } = frame?.result || {};
  if (!validRole(role)) return renderSkport(reason === "connected" ? "failed" : reason, data);
  if ((await cookie())?.value !== cred) return renderSkport("login", data);
  await chrome.storage.local.set({ cred, skGameRole: role });
  renderSkport("connected", data);
}

// Several startup callbacks request a sync. Share the in-flight lookup and
// avoid repeated SDK requests when the tab needs manual attention.
function syncGameSession() {
  if (!skportSync) {
    skportSync = checkEndfieldSession()
      .catch(() => renderSkport("failed", {}))
      .finally(() => { skportSync = null; });
  }
  return skportSync;
}

setInterval(() => {
  if (skportWasLive || currentSetupPage === "p1") syncGameSession();
}, 10000);
