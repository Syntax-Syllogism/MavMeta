# MavMeta

MavMeta is a powerful, localhost control center designed specifically for Salesforce Administrators and Developers. It streamlines complex org management and metadata operations into a fast, modern desktop experience.

## Key Features

- **🚀 Effortless Org Management**
  - **Quick-Switch:** Instantly toggle between production, sandbox, and scratch orgs.
  - **Single-Click Login:** Open any authorized org in your default browser without searching for passwords.
  - **Scratch Org Wizard:** Create and configure scratch orgs in seconds with a guided setup.

- **🔍 Deep Metadata Discovery**
  - **Browse & Filter:** Quickly find components across hundreds of metadata types.
  - **XML Preview:** View raw component XML source directly in the app—no need to download or search through local files.
  - **Modified Tracking:** See who changed what and when, directly in the explorer.

- **🛠️ Object Manager (Beta)**
  - **Fast Browsing:** Explore standard and custom objects with a high-performance UI.
  - **Child Metadata:** Inspect fields, validation rules, and other child components with ease.

- **🛒 Metadata Cart Workflow**
  - **Staging:** "Shop" for components from different types and objects, adding them to a unified cart.
  - **Bulk Actions:** Perform operations on your entire "hit list" at once.
  - **Destructive Deploys:** Safely validate and deploy destructive changes with real-time progress and safety checks.
  - **Cross-Org Compare:** Compare your staged items against other orgs to identify differences before you deploy.

- **🧪 Advanced Tools**
  - **REST Explorer:** Test and explore Salesforce APIs with a built-in interactive playground.
  - **SOQL Explorer:** Compose, run, and iterate on SOQL queries against any connected org with instant results. Export results to .csv or .json files.
  - **LWC Playground:** Edit and deploy Lightning Web Components in the browser. A single edited file is saved via the fast Salesforce Tooling API; saving several files together is one Metadata API deploy, so either all of them save or none do. For bundles that import custom fields via `@salesforce/schema` (e.g. `import FIELD from '@salesforce/schema/MyObject__c.MyField__c'`), MavMeta automatically retries the deploy through the Metadata API to work around a confirmed Salesforce Tooling API bug. The fallback is transparent — saves succeed as normal, though they may take a few extra seconds.

- **🎨 Modern User Experience**
  - **Dark & Light Modes:** Choose the theme that fits your workflow.
  - **Search Everywhere:** Fast, responsive filtering for types, components, and objects.
  - **Local Privacy:** Runs entirely on your machine; your credentials and metadata stay local.

## Technical Overview

The frontend is Svelte 5. The backend is a local Node server (Fastify) that uses Salesforce TypeScript libraries directly (`@salesforce/core` + Metadata and Tooling API usage).

## Frontend Architecture

`src/mainview/App.svelte` is the app shell and orchestration layer. It owns the active org, selected tool, metadata explorer state, and shell modals; cart, deploy, compare, and saved-list workflows live in `cart/cart-controller.svelte.ts` (`CartController`). Put new workflow logic in the dedicated controller, workflow component, or pure view-model helper rather than adding it to `App.svelte`.

Primary UI components and controllers:

- `cart/cart-controller.svelte.ts`: rune-based controller for staged items, cart workflow state, deploy/compare operations, and saved lists, with explicit org-change, cart-change, and workflow reset methods.
- `orgs/OrgDirectory.svelte`: org auth form, org directory table, and org row actions.
- `metadata/MetadataExplorer.svelte`: metadata type discovery/filtering, component explorer, grouping, and inspector.
- `cart/MetadataCartWizard.svelte`: staged metadata review, action stepper, destructive confirmation, and result/progress UI.
- `StatusBar.svelte`, `AliasModal.svelte`, `ScratchDeleteModal.svelte`: stable shell/modal primitives extracted from `App.svelte`.

Pure view-model helpers (unit-tested):

- `metadata/metadata-view-model.ts`
- `cart/cart-view-model.ts`
- `deploy/deploy-view-model.ts`

## Security

MavMeta runs entirely on `127.0.0.1`, makes no telemetry calls, and
never persists Salesforce credentials of its own. For the full threat
model and the steps you can run locally to verify those claims, see
[docs/security.md](docs/security.md). To report a vulnerability, see
[SECURITY.md](SECURITY.md).

## Getting Started

### End-user (npm)

Requires Node.js 22.22.2 or newer.

```bash
# Run latest published release without installing globally
npx @syntax-syllogism/mavmeta@latest

# Or install globally
npm install -g @syntax-syllogism/mavmeta
mavmeta
```

The npm CLI launch starts the local server in static mode and opens MavMeta in your default browser.

Run `mavmeta --help` to see CLI options or `mavmeta --version` to print the installed version. Both commands exit without starting the server.

### Developer (from source)

```bash
# Install dependencies
npm install

# Run backend + frontend together (recommended)
npm run dev:local

# Run backend only
npm run dev:server

# Run frontend only (Vite on :5173)
npm run dev:web

# Typecheck + tests
npm run typecheck
npm run test

# Build frontend assets
npm run build

# Run single-process local app (serves built frontend + API)
npm start
```

## Runtime

- Vite frontend runs at `http://localhost:5173`.
- If `5173` is busy, `npm run dev:local` fails fast so the frontend and backend do not disagree about the session bootstrap origin. Free the port or set `MAVMETA_WEB_PORT` for both processes.
- Node backend runs at `http://127.0.0.1:8787` by default.
- Vite proxies `/api/*` requests to the backend in development.
- `npm start` serves the built frontend from the backend process on backend host/port.
- `npx @syntax-syllogism/mavmeta` / `mavmeta` runs the packaged CLI in static mode, requests an ephemeral local port, and opens the browser automatically. Use `--help` or `--version` for CLI information without starting the server.

Optional backend env vars:

- `MAVMETA_HOST` (default: `127.0.0.1`)
- `MAVMETA_PORT` (default: `8787`)
- `MAVMETA_WEB_PORT` (default: `5173`)

`MAVMETA_HOST` and `MAVMETA_PORT` also configure the packaged CLI. `MAVMETA_WEB_PORT` is used by the source development servers.

## Project Structure

```text
├── src/
│   ├── server/             # Node backend (Fastify + Salesforce services)
│   ├── shared/             # Shared DTOs/types
│   └── mainview/
│       ├── App.svelte      # App shell + orchestration
│       ├── StatusBar.svelte
│       ├── AliasModal.svelte
│       ├── ScratchDeleteModal.svelte
│       ├── backend/
│       │   └── backend-client.ts  # HTTP client to /api
│       ├── orgs/
│       │   └── OrgDirectory.svelte
│       ├── metadata/
│       │   ├── MetadataExplorer.svelte
│       │   ├── metadata-view-model.ts
│       │   └── org-metadata-loader.ts
│       ├── cart/
│       │   ├── MetadataCartWizard.svelte
│       │   ├── DiffViewerModal.svelte
│       │   ├── cart-controller.svelte.ts
│       │   ├── cart-view-model.ts
│       │   ├── saved-shopping-lists.ts
│       │   └── types.ts
│       ├── soql/
│       │   ├── SoqlExplorer.svelte
│       │   └── soql-builder.ts
│       ├── deploy/
│       │   └── deploy-view-model.ts
│       ├── App.test.ts     # Component behavior tests for main workflows
│       ├── main.ts
│       ├── index.html
│       └── app.css
├── vite.config.ts
├── svelte.config.js
└── package.json
```

## Notes

- Active development target is Node/npm.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## Contributing

Please read [CONTRIBUTING.md](CONTRIBUTING.md) for details on our code of conduct, and how to report problems and suggest changes through issues.

## Code of Conduct

We are committed to fostering a welcoming community. Please review our [Code of Conduct](CODE_OF_CONDUCT.md).
