const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const src = fs.readFileSync(path.join(__dirname, "..", "popup.skport.js"), "utf8");
const url = "https://game.skport.com/endfield/sign-in";

function fixture() {
  const values = {};
  const elements = {};
  const tabs = [{ id: 11, url }, { id: 12, url, active: true }];
  const role = { roleId: "34567893", serverId: "2", nickName: "Example" };
  let reads = 0;
  const api = {
    async getActiveRoleV2(game) {
      assert.equal(game, "ef");
      reads++;
      return { serverRole: role, token: "never return this" };
    },
  };
  const ctx = vm.createContext({
    setTimeout, clearTimeout, setInterval() {}, currentSetupPage: "pGoogle",
    location: new URL(url),
    document: {
      body: { innerText: "Daily Sign-in\nExample\nAsia" },
      getElementById(id) {
        return elements[id] ||= {
          setAttribute() {}, closest() {}, querySelector() {}, classList: { toggle() {} },
        };
      },
    },
    window: { GL_ACCOUNT_SDK: { Role: { API: api } } },
    localStorage: { getItem: () => null },
    toggleDashboardControls() {},
    chrome: {
      storage: { local: {
        async get() { return { ...values }; },
        async set(data) { Object.assign(values, data); },
        async remove(keys) { keys.forEach(key => delete values[key]); },
      } },
      cookies: { async get() { return { value: "fake-session" }; } },
      tabs: { query: async () => tabs },
      scripting: { async executeScript({ target, world, func }) {
        assert.equal(target.tabId, 12);
        assert.equal(world, "MAIN");
        return [{ result: await func() }];
      } },
    },
  });
  vm.runInContext(src, ctx);
  return { ctx, values, elements, api, role, reads: () => reads };
}

test("missing cache uses selected role with its actual server and no SDK token", async () => {
  const { ctx, values, reads } = fixture();
  await Promise.all([ctx.syncGameSession(), ctx.syncGameSession()]);
  assert.deepEqual(values, { cred: "fake-session", skGameRole: "3_34567893_2" });
  assert.equal(reads(), 1);
  assert.deepEqual({ ...await ctx.readEndfieldRole() }, { role: "3_34567893_2" });
});

test("old full role works without SDK, bare ID doesn't imply a server", async () => {
  const { ctx } = fixture();
  delete ctx.window.GL_ACCOUNT_SDK;
  ctx.localStorage.getItem = () => "3::456789::3";
  assert.equal((await ctx.readEndfieldRole()).role, "3_456789_3");
  ctx.localStorage.getItem = () => "456789::";
  assert.equal((await ctx.readEndfieldRole()).role, undefined);
});

test("rejects mismatched, invalid and off-site results", async () => {
  const { ctx, role, reads } = fixture();
  ctx.location = new URL("https://example.org/endfield/sign-in");
  assert.equal((await ctx.readEndfieldRole()).reason, "page");
  assert.equal(reads(), 0);
  ctx.location = new URL(url);
  role.nickName = "Other";
  assert.equal((await ctx.readEndfieldRole()).reason, "different");
  role.roleId = "bad-id";
  assert.equal((await ctx.readEndfieldRole()).role, undefined);
});

test("a session change during lookup cannot combine two accounts", async () => {
  const { ctx, values, elements } = fixture();
  Object.assign(values, { cred: "old", skGameRole: "3_12345_3" });
  let n = 0;
  ctx.chrome.cookies.get = async () => ({ value: "fake-" + n++ });
  await ctx.syncGameSession();
  assert.deepEqual(values, {});
  assert.equal(elements["page1-stat-skport-name"].innerText, "Disconnected");
});

test("signed out skips lookup and explains what to do", async () => {
  const { ctx, values, elements, reads } = fixture();
  ctx.chrome.cookies.get = async () => null;
  await ctx.syncGameSession();
  assert.equal(reads(), 0);
  assert.deepEqual(values, {});
  assert.match(elements["skport-help"].textContent, /Sign in/);
});
