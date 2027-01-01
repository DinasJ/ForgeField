# Privacy Policy — ForgeField

**Last updated:** December 2026

ForgeField ("the extension") is a browser extension that connects your SKPORT session with Google Apps Script and Discord for automation and notifications. This policy describes what data the extension uses and where it is stored.

## Data we collect and use

- **Google account:** When you connect Google, we use OAuth to obtain access tokens. We request only the scopes needed for the extension: creating and updating Apps Script projects and deployments, allowing the deployed script to make outbound requests (e.g. to SKPORT and Discord), and reading/writing Drive files for the script project. We do not request or use `script.processes` (viewing or managing running script executions). We do not access your email, calendar, or other Google data beyond the scopes you approve.
- **Discord account:** When you connect Discord, we use OAuth to obtain an access token and to fetch your Discord user id and username (and optionally avatar) for display in the extension. We do not access your servers, messages, or other Discord data beyond the "identify" scope.
- **SKPORT** — ForgeField checks your session cookie and reads your Endfield character and server from the Daily Sign-in page.
- **Discord notifications** — You can optionally configure a webhook and nickname for claim reports.

## Where data is stored

ForgeField stores connection details and preferences in this browser. Running a claim or saving a schedule sends the SKPORT session credential, character, server and nickname to your private Google Apps Script. If Discord notifications are on, the script also receives the webhook URL and Discord user ID to send reports.

When you save a schedule, the script keeps this configuration in your Google account’s Apps Script user properties so it can run with your browser closed. Updating the schedule replaces the saved configuration. Changing settings locally or removing the extension does not remove a Google trigger or its saved data. You can manage triggers and the project in Google Apps Script. The extension author does not operate a server to collect this information.

## Data we do not sell or share

We do not sell, rent, or share your personal data with third parties for advertising or marketing. We do not use your data for any purpose other than providing the extension’s functionality (Google Apps Script deployment, Discord identity display, SKPORT connection status, and optional notifications).

## Permissions

The extension requests permissions (e.g. identity, storage, cookies, access to specific sites) only to implement the features described above. For a short justification of each permission, see [PERMISSIONS.md](PERMISSIONS.md).

## Changes

We may update this privacy policy from time to time. The "Last updated" date at the top will be revised when we do. Continued use of the extension after changes constitutes acceptance of the updated policy.

## Contact

If you have questions about this privacy policy or the extension’s data practices, please open an issue in the extension’s repository or contact the developer via the support channel listed in the store listing.
