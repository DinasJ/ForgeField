const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const src = fs.readFileSync(path.join(__dirname, "..", "popup.js"), "utf8");
const root = "https://script.googleapis.com/v1/projects";
const url = "https://script.google.com/macros/s/test-id_1/exec";
const project = { scriptId: "test-project", deploymentId: "test-id_1", url };
function deployment(access = "MYSELF") {
  return {
    deploymentId: project.deploymentId,
    deploymentConfig: { versionNumber: 1, description: "ForgeField private automation" },
    entryPoints: [{ webApp: { url, entryPointConfig: { access, executeAs: "USER_DEPLOYING" } } }],
  };
}

function fixture(...responses) {
  const values = { googleToken: "fake-google", cred: "fake-skport", skGameRole: "3_12345_2",
    notifyEnabled: false, webhookUrl: "fake-discord" };
  const calls = [], opened = [], errors = [], elements = {};
  const ctx = vm.createContext({
    setInterval() {}, console, URL,
    document: {
      addEventListener() {}, querySelectorAll: () => [], querySelector: () => null,
      getElementById: id => elements[id] ||= { disabled: false, addEventListener() {}, dataset: {}, style: {} },
    },
    chrome: {
      extension: {}, runtime: { onMessage: { addListener() {} } },
      storage: {
        local: {
          get: async () => ({ ...values }),
          set: async data => Object.assign(values, data),
        },
        onChanged: { addListener() {} },
      },
      tabs: { create: async tab => opened.push(tab.url) },
    },
    alert: message => errors.push(message),
    confirm: () => false,
    syncGameSession: async () => {},
    fetch: async (target, options) => {
      calls.push({ target, ...options });
      if (!responses.length) throw Error("Unexpected request");
      const data = responses.shift();
      return { ok: !data.error, status: data.error ? 403 : 200,
        json: async () => { if (typeof data === "string") throw Error("HTML"); return data; } };
    },
  });
  vm.runInContext(src, ctx);
  return { ctx, values, calls, opened, errors, elements };
}

test("reopening setup recovers a completed deployment with only GET requests", async () => {
  const f = fixture({ deployments: [{ deploymentId: "head" }], nextPageToken: "next" },
                    { deployments: [deployment()] });
  f.values.privateProject = { scriptId: project.scriptId };
  await f.ctx.handleDeploymentFlow();
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.calls.map(c => c.method), ["GET", "GET"]);
  assert.equal(f.calls[1].target, root + "/test-project/deployments?pageToken=next");
  assert.deepEqual({ ...f.values.privateProject }, project);
  assert.deepEqual(f.opened, [url]);
  assert.equal(f.values.googleAuthPending, true);
  assert.equal(f.values.googleWebAppAuthorized, false);
});

test("reconnecting a saved deployment is read-only even with a missing cached URL", async () => {
  for (const cachedUrl of [url, undefined]) {
    const f = fixture(deployment());
    f.values.privateProject = { ...project, url: cachedUrl };
    await f.ctx.handleDeploymentFlow();
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.calls.map(c => c.method), ["GET"]);
    assert.equal(f.calls[0].target, root + "/test-project/deployments/test-id_1");
    assert.deepEqual(f.opened, [url]);
  }
});

test("creation validates the response, opens the result and uploads no personal configuration", async () => {
  const f = fixture({ scriptId: project.scriptId }, {}, { versionNumber: 1 }, deployment());
  await f.ctx.handleDeploymentFlow();
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.opened, [url]);
  assert.deepEqual(f.calls.map(c => c.method), ["POST", "PUT", "POST", "POST"]);
  const { files } = JSON.parse(f.calls[1].body);
  assert.equal(JSON.parse(files[1].source).webapp.access, "MYSELF");
  assert.doesNotMatch(files[0].source, /fake-skport|fake-discord|fake-google/);
  const app = vm.createContext({ ContentService: { MimeType: { JSON: "json" },
    createTextOutput: text => ({ setMimeType: () => JSON.parse(text) }) } });
  vm.runInContext(files[0].source, app);
  assert.deepEqual(app.doGet({ parameter: { check: "1" } }),
    { status: "authorized", app: "ForgeField", version: 2 });
  assert.equal(app.doPost({ postData: { type: "text/plain", contents: "{}" } }).status, "error");
});

test("unrelated, public or unverified deployments do not trigger uploads or open tabs", async () => {
  const unaffiliated = deployment();
  unaffiliated.deploymentConfig.description = "Another app";
  for (const response of [{ deployments: [unaffiliated] }, { deployments: [deployment("ANYONE_ANONYMOUS")] },
                          { error: { message: "Failed to verify" } }]) {
    const f = fixture(response);
    f.values.privateProject = { scriptId: project.scriptId };
    await f.ctx.handleDeploymentFlow();
    assert.deepEqual(f.calls.map(c => c.method), ["GET"]);
    assert.deepEqual(f.opened, []);
    assert.equal(f.values.googleAuthPending, undefined);
  }
});

test("only deployment URLs on the exact Google Apps Script host are accepted", () => {
  const { ctx } = fixture();
  assert.ok(ctx.isForgeFieldWebApp(url, project.deploymentId));
  assert.ok(ctx.isForgeFieldWebApp(url.replace("/macros/", "/a/macros/example.com/")));
  assert.equal(ctx.isForgeFieldWebApp(url, "another-id"), false);
  for (const invalid of [null, "", url.replace("https:", "http:"), url.replace("exec", "dev"),
    url.replace(".com", ".com.example.org"), url + "#x", url + "?x=y", url + "/extra"]) {
    assert.equal(ctx.isForgeFieldWebApp(invalid), false);
  }
});

test("Google login HTML is not proof of authorization", async () => {
  const f = fixture("<html>sign in</html>");
  f.values.privateProject = project;
  await f.elements["finish-ive-completed"].onclick();
  assert.equal(f.calls[0].target, url + "?check=1");
  assert.equal(f.calls[0].credentials, "include");
  assert.equal(f.values.googleWebAppAuthorized, undefined);
  assert.match(f.elements["finish-status"].textContent, /Finish authorization/);
});

test("schedule requires a verified private app and JSON success, with Discord off", async () => {
  const f = fixture({ status: "authorized", app: "ForgeField", version: 2 }, { status: "success" },
                    { status: "error", message: "Failed" });
  Object.assign(f.values, { privateProject: project, webAppUrl: url, savedScriptId: project.scriptId,
    googleWebAppAuthorized: true });
  await f.ctx.sendAutomation("SCHEDULE", { scheduledHour: 0, scheduledMinute: 45 });
  const call = f.calls[1];
  assert.equal(call.credentials, "include");
  assert.equal(call.headers["Content-Type"], "application/json");
  const payload = JSON.parse(call.body);
  assert.equal(payload.scheduledHour, 0);
  assert.equal(payload.scheduledMinute, 45);
  assert.equal(payload.discord_notify, false);
  assert.equal(payload.discordWebhook, undefined);
  await assert.rejects(f.ctx.sendAutomation("CLAIM"), /Failed/);
});
