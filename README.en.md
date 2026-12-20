# RelayVault

[한국어](README.md) · [MIT license](LICENSE) · [Report a security issue](SECURITY.md)

**Preparing for beta. Test accounts only.** Choose a [published release](https://github.com/imdoitnow/relayvault-oss/releases) for installation. A version in the development branch may be unreleased. RelayVault is a self-hosted credential vault for agents. You approve aliases and login origins. An agent controls its own browser and requests a login over MCP. No hosted account or server is included.

## Try it locally

Open [Try-RelayVault.html](Try-RelayVault.html) locally for a Korean-language offline simulation of device approval, account grants and sign-in. No installation or real credentials are needed. This development file is not included in beta.1.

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
