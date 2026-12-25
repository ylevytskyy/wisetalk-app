# WiseTalk

An end-to-end encrypted messenger with voice and video calls. One Expo app for iOS, Android and web, a NestJS microservice backend, and a shared Rust crypto core built on [OpenMLS](https://github.com/openmls/openmls).

> [!WARNING]
> WiseTalk has not been released, and its cryptography has not had an independent audit. Do not rely on it for sensitive conversations yet.

## Features

- **Chats:** text, images, video and voice notes, with delivered and read receipts, typing and presence.
- **Groups:** up to 256 accounts, with admins, invite links and an encrypted title, description and avatar.
- **Calls:** 1:1 and group voice and video, up to 32 participants.
- **Several devices:** link a tablet or browser by QR code and bring over the last 30 days of history.
- **Contact discovery:** the server does not see the phone numbers you look up.
- **Languages:** Ukrainian and English.

## How it protects messages

- Every conversation is an [MLS](https://www.rfc-editor.org/rfc/rfc9420) group whose members are devices. The server orders and delivers ciphertext.
- Call media is encrypted with keys derived from the same MLS group.
- History lives on devices. The server deletes a queued message once the receiving device confirms it.
- Attachments are encrypted before upload, and their keys travel inside the encrypted message.
- Contact lookup uses an oblivious pseudorandom function ([RFC 9497](https://www.rfc-editor.org/rfc/rfc9497)).

The server still handles some metadata: phone numbers at sign-up, which accounts share a conversation, and when messages are delivered. The [internal security review](docs/security/m10-security-review.md) lists the risks that review accepted. Backend services do not use TLS between themselves yet, and the Kafka event bus is not authenticated, so run them on a private network.

## Architecture

```mermaid
flowchart LR
  app[Expo app<br/>iOS, Android, web] -->|REST| edge
  app <-->|WebSocket| realtime
  app <-->|encrypted media| livekit[LiveKit]
  edge -->|gRPC| services[Domain services]
  realtime -->|gRPC| services
  services --> postgres[(Postgres)]
  services --> valkey[(Valkey)]
  services --> kafka[(Kafka API)]
  services --> s3[(S3 storage)]
```

| Path | Contents |
|---|---|
| `apps/mobile` | The Expo app |
| `apps/ui-kit` | Storybook for the design system |
| `apps/edge`, `apps/realtime` | Public REST API and WebSocket gateway |
| `apps/svc-*` | Identity, keys, messaging, groups, media, calls, notifications and contacts; `svc-echo` is the service template |
| `libs/client/crypto` | Rust crypto core, with native and WebAssembly bindings |
| `libs/features`, `libs/ui` | App features and design system |
| `libs/contracts`, `libs/server` | gRPC and event schemas, shared server code |
| `infra` | Docker Compose, Dockerfile and Helm chart |

Design decisions are in [docs/adr](docs/adr), the terms used in the code are in [CONTEXT.md](CONTEXT.md), and the overall design is in the [foundation spec](specs/foundation/spec.md).

## Getting started

You need Node.js 24 or newer, pnpm 11, Docker, and Rust installed through rustup.

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.129 --locked
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
```

Check the setup by running the sign-up flow in a browser. This builds the web app and the services it needs, then starts them with temporary databases in Docker:

```bash
pnpm nx run mobile:signup-e2e
```

No SMS provider is needed: test runs read the code from a development-only endpoint.

To work on the app, start the development server on port 8107 and press `w` for web:

```bash
pnpm nx start mobile
```

The [app README](apps/mobile/README.md) covers connecting it to a local backend, simulators and native builds.

### Local infrastructure

Docker Compose runs Postgres, Valkey, Redpanda, SeaweedFS, LiveKit and Grafana. It does not start the WiseTalk services.

```bash
pnpm stack:install
cp infra/.env.example infra/.env   # then replace the placeholders
pnpm stack:up
pnpm stack:smoke
```

`pnpm stack:down` stops it and **deletes its data**.

## Development

| Command | What it does |
|---|---|
| `pnpm nx affected -t lint test build` | Checks the projects you changed |
| `pnpm nx run-many -t lint test build` | Checks everything; needs Docker and `cargo-deny` |
| `pnpm nx run ui-kit:storybook` | Opens the design system on port 6107 |
| `pnpm license:check` | Checks dependency licenses |
| `pnpm helm:lint` | Checks the Helm chart; needs Helm |

## License

WiseTalk is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). If you run a modified version as a network service, you must offer its source to the people who use it.

The vendored OpenMLS code and its test vectors keep their [MIT license](libs/client/crypto/core/vendor/openmls/LICENSE).
