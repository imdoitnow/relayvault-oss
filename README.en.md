# RelayVault

[한국어](README.md) · [MIT license](LICENSE) · [Report a security issue](SECURITY.md)

**[v0.1.0-beta.4](https://github.com/imdoitnow/relayvault-oss/releases/tag/v0.1.0-beta.4) · Test accounts only.**

**How can an AI agent test a page as both a member and an admin without asking me to paste passwords into chat?**

I’m not a developer. When I started using AI for QA, I kept stopping to sign in with different accounts. Some passwords didn’t belong in a chat history. I built RelayVault so I could ask the agent to switch roles by name.

RelayVault is a self-hosted vault for browser agents such as Codex. An operator approves a device, a test account and a login origin. The agent requests sign-in by account alias over MCP. The login worker handles the password. The MCP response reports form submission without returning the password to the model.

[Offline simulation](Try-RelayVault.html) (download and open locally, Korean UI) · [Trust boundaries](#trust-boundaries)

![Member and admin sign-ins in separate Chrome sessions](docs/media/qa-en.gif)

[Watch the 60-second demo](docs/media/qa-en.mp4) · [한국어 영상](docs/media/qa-ko.mp4) · [MCP response walkthrough · 32 seconds](docs/media/login.mp4)

See which role can open User management on a sample site. The chat is illustrative. The console and Chrome captures come from a real RelayVault test run using MCP.

| Task | Manual sign-in | With RelayVault |
| --- | --- | --- |
| Switch roles | Sign in for each account | Request an approved alias such as `member` |
| Enter a password | Type it or use autofill | The login worker fills the form |
| Check the result | Verify the account on the site | After `submitted`, verify the account in the browser |

The server and worker handle plaintext passwords. There has been no independent security audit. Sign out of each session after testing. Revoking access may leave existing sessions active.

**How do you handle multiple test accounts today?** [Share what worked or where you got stuck](https://github.com/imdoitnow/relayvault-oss/issues/new?template=feedback.md). Issues are public. Omit account details and logs. [Report security concerns privately](SECURITY.md).

## Windows quick start

**For an existing HTTPS vault, use [RelayVault-Connect.zip](https://github.com/imdoitnow/relayvault-oss/releases/download/v0.1.0-beta.4/RelayVault-Connect.zip).** Skip installation if this PC is already connected.

**Already connected?** Give the agent the account alias. On supported sites, RelayVault selects the sign-in flow before submitting the password. With automatic updates enabled, the verified runtime takes effect the next time the MCP server starts.

1. On Windows x64, check for Node.js 24, Codex CLI and Chrome or Edge.
2. Verify the download against [SHA256SUMS](https://github.com/imdoitnow/relayvault-oss/releases/download/v0.1.0-beta.4/SHA256SUMS). Extract it to your home directory, run `RelayVault-Connect\Connect-RelayVault.cmd` and keep the folder in place.
3. Enter your administrator’s HTTPS vault address, approve the device in your browser, grant access to the required test accounts and restart Codex.

Use [RelayVault-Setup.exe](https://github.com/imdoitnow/relayvault-oss/releases/download/v0.1.0-beta.4/RelayVault-Setup.exe) for the [experimental standalone PC vault](docs/windows-service.ko.md) (Korean guide). Installing the local service requires administrator approval. The EXE also bundles Node.js for PCs without Node.js 24. Choose **새 기기 연결** (Connect a new device) for remote access only.

## Try it locally

Open [Try-RelayVault.html](Try-RelayVault.html) locally for a Korean-language offline simulation of device approval, account grants and sign-in. No installation or real credentials are needed.

### Local development server

Use a fresh source directory, Node.js 24, npm and a regular Linux user.

```sh
bash scripts/install.sh
node demo.js
```

Keep the demo local. For a persistent deployment, use a dedicated Linux user and an HTTPS reverse proxy. Replace the example origin with your own verified address.

```sh
bash scripts/setup-server.sh https://vault.example.org
```

See the [server guide](docs/quickstart.ko.md) and [deployment notes](deploy/persistent.ko.md) in Korean. Back up the data and keys separately.

## Connect a client

Install on the machine running the agent. Use a separate, short-lived device grant for each environment. Start with one test alias.

- [Windows](docs/windows.ko.md) uses DPAPI and a local Codex CLI registration.
- [macOS](docs/mac.ko.md) has an experimental Keychain client for Codex CLI and Chrome. It has not been run on a Mac.
- [Linux](docs/browser-mcp.ko.md) supports manual setup and a separate [isolated login service](docs/isolated-login.ko.md).

Ask the agent to list approved aliases, use a fresh browser profile, sign in with one alias, verify the expected identity and workspace, then sign out. A submitted form does not prove authentication. Revoking a grant does not end existing website sessions.

## Trust boundaries

The server decrypts stored credentials. The login worker processes plaintext credentials. MCP does not return passwords to the model. A process running as the same OS user may still access credentials or authenticated browser sessions. Folder and all-account grants can include future accounts. Ego sequential mode shares browser storage. This project has not had an independent security audit.
