<p align="center">
  <img src="logo-light.svg" alt="ForgeField" width="320"/>
</p>

# ForgeField

**Connect SKPORT with Google Apps Script and Discord for automation and notifications.**

ForgeField links your [SKPORT](https://game.skport.com/endfield/sign-in) session to a private Google Apps Script web app in your own Drive. Use it to run a claim once, schedule daily claims and optionally receive Discord notifications.

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)

---

## Features

- **SKPORT connection** — Detects when you’re signed in to the SKPORT website and shows connection status in the extension. Syncs your role from an open SKPORT tab so the extension knows which account is active.
- **Google account linking** — Sign in with Google to create and manage an Apps Script project. The extension deploys a small web app that runs your automation (e.g. claim triggers) and can be called from the extension or on a schedule.
- **Discord account linking** — Connect your Discord account so the extension can display your username and avatar. Optionally add a Discord webhook URL to send claim reminders or other notifications to a channel you choose.
- **One-click deployment** — The extension generates the Apps Script code and deploys it as a web app for you. You can open the script in the Google Apps Script editor anytime to view or edit it.
- **Enable Google Access** — After deployment, you grant the web app access once. The extension then uses that to run “Auto-claim Once” and to enable daily automation.
- **Auto-claim Once** — Trigger a single claim run by calling your deployed web app from the extension. Requires Google access to be enabled.
- **Daily Automation** — Google Apps Script runs a daily trigger around your selected time, even while the browser is closed.
- **Private deployment** — Only the deploying Google account can call the web app. The generated source contains no SKPORT session or Discord webhook.

---

## Supported Browsers

| Browser   | Support |
|----------|--------|
| Chrome   | Yes (Manifest V3) |
| Edge     | Yes |
| Brave    | Yes |
| Firefox  | Yes (Manifest V3, Gecko) |

Minimum versions: Chrome/Edge 88+, Firefox 109+.

---

## Installation

### Brave, Chrome and Edge

1. [Download ForgeField 1.0.1 for Chromium](https://github.com/DinasJ/ForgeField/releases/download/v1.0.1/ForgeField-1.0.1-Chromium.zip). Extract the ZIP into a permanent folder.
2. Open `brave://extensions`, `chrome://extensions` or `edge://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`. Pin ForgeField from the Extensions menu.

**Testing on another PC** — Sign in again on the second PC. Creating a script there creates a separate project. If you already have a daily trigger, skip **Save schedule** to avoid duplicate runs.

**Updating** — Replace the files in the original release folder and click **Reload**. The source checkout can have a different extension ID and separate settings.

### Firefox development

Clone the repository. Open `about:debugging` → **This Firefox** → **Load Temporary Add-on** and select the checkout’s `manifest.json`.

---

## Getting Started

### 1. Open the extension

Click the ForgeField icon in your browser toolbar to open the popup.

### 2. Connect SKPORT

- If you’re not already signed in, use the extension’s link to open the [SKPORT sign-in page](https://game.skport.com/endfield/sign-in).
- Select your character and reopen ForgeField in the same browser window. It checks the SKPORT session and obtains the selected character and server from the Daily Sign-in page.

### 3. Link Google

- In the setup flow, choose to link your **Google account**.
- Sign in and review the requested Apps Script and Drive access. If the popup closes during sign-in, reopen it and select **Continue**.
- For `redirect_uri_mismatch`, expand **Google redirect error?** and register the displayed address under **Authorized redirect URIs** for the web client in [Google Cloud](https://console.cloud.google.com/auth/clients). Include the final slash.

### 4. Link Discord (optional)

- In the setup flow, choose to link your **Discord account**. Authorize with the “identify” scope so the extension can show your username and avatar.
- Optionally, add a **Discord webhook URL** in the extension settings if you want notifications (e.g. claim reminders) sent to a channel you own.

### 5. Activate the private script

Select **Create Script & Open Google Tab** and use the same Google account that created the script. After Google grants access, reopen ForgeField and select **Check Authorization**. If setup stopped early, **Resume private setup** checks the saved project for a matching private deployment. Keep older scripts separate and check for any old triggers that may still run.

### 6. Use the dashboard

- **Auto-claim Once** — Runs your deployed script once (e.g. to trigger a claim). Enable Google Access first.
- **View Generated Script** — Opens your Apps Script project in the browser so you can view or edit the code.
- **Daily Automation** — Set a time and select **Save schedule**. After a successful save, use **Update** to refresh the schedule, SKPORT session or Discord settings. Check **Triggers** in Apps Script for the daily `automatedMain` trigger. Resetting the extension locally does not remove a Google trigger.

---

## Project Structure

```
ForgeField/
├── manifest.json       # Extension manifest (MV3)
├── background.js       # Service worker: OAuth, messaging, SKPORT cookie watcher
├── popup.html          # Popup UI structure
├── popup.js            # Popup logic, lifecycle, dashboard, deployment
├── popup.discord.js    # Discord UI and auth flow
├── popup.skport.js     # SKPORT / Google setup and status
├── style.css           # Styles and fonts
├── icons/              # Extension icons (16, 32, 48, 128)
├── fonts/              # HarmonyOS Sans (optional, for UI)
├── PRIVACY.md          # Privacy policy (for store listings)
├── PERMISSIONS.md      # Permission justifications for stores
└── README.md           # This file
```

The source checkout runs directly as an unpacked extension.

---

## Permissions and Privacy

The extension requests only the permissions it needs:

- **Identity** — Google and Discord OAuth sign-in.
- **Storage** — Save linked accounts, preferences, and deployment state locally.
- **Cookies** — Read SKPORT session cookie to show SKPORT connection status.
- **Scripting / Tabs / Active tab** — Read game role from an open SKPORT tab and open sign-in/script/access pages when you click buttons.

Running a claim sends the session and selected role to your private Google script. Scheduling also saves that configuration in the script’s user properties. See [PRIVACY.md](PRIVACY.md) and [PERMISSIONS.md](PERMISSIONS.md) for details.

---

## Development

- **Load unpacked** from this repo (see [Installation](#installation)).
- **Popup console:** Right-click the extension icon → Inspect popup (or use the extension’s “Inspect” link on `chrome://extensions`).
- **Background:** On `chrome://extensions`, click “Service worker” under ForgeField to open the background script console.
- **Debug logging:** In `popup.js` and `background.js`, set `const DEBUG = true` at the top to enable console logging (leave `false` for production).

### Chromium releases

Run `node --test --test-isolation=none tests/*.test.cjs` with Node 24, then `python packaging/build.py` with Python 3. The ZIP is written to `dist/`. The builder includes only the extension files, instructions and policy documents. It adds a fixed public key to the release manifest so changing the extraction path keeps the same extension ID.

The project owner must register the release redirect below in the [Google web client](https://console.cloud.google.com/auth/clients) and, for Discord login, the [Discord Developer Portal](https://discord.com/developers/applications). Keep existing development redirects.

```text
https://opjblkaklejckhekpfpjldohhgdodcaf.chromiumapp.org/
```

---

## License

This project is licensed under the **GNU General Public License v3.0**. See the [LICENSE](LICENSE) file for the full text. You may use, modify, and distribute the code under the terms of the GPL v3; derivative works must be disclosed and licensed under the same license.

---

## Contributing and Support

- **Bugs and feature requests:** Open an [issue](https://github.com/DinasJ/ForgeField/issues) on GitHub.
- **Code changes:** Fork the repo, make your changes, and open a pull request. By contributing, you agree that your contributions will be licensed under GPL v3.

If you use ForgeField and find it helpful, consider starring the repo or sharing it with other Endfield players.
