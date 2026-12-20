# MediaFlow Companion History Sync Server

Standalone Node.js REST server that syncs MediaFlow's download history across browsers/machines using **MongoDB Atlas**, **local MongoDB**, or a zero-dependency **local JSON file**.

> **Why a companion server?**
> Chrome/Brave MV3 extensions cannot open raw `mongodb://` or `mongodb+srv://` TCP sockets from browser JavaScript (and MongoDB Atlas Data API reached EOL in September 2025). This lightweight server bridges MediaFlow's **Settings → History sync** HTTP(S) client directly to MongoDB or local disk.

---

## Quick Start 1 — Local JSON File (Zero Dependencies)

No `npm install` or database required:

```bash
npm run history-server
```

This starts the server on `http://127.0.0.1:4789` and stores history atomically in `server/data/history.json`.

In MediaFlow **Settings → History sync**:
1. Enable **Sync history to server**.
2. Set **Server URL** to `http://127.0.0.1:4789`.
3. Click **Test connection** → **Sync now**.

---

## Quick Start 2 — MongoDB Atlas (`mongodb+srv://...`) or Local MongoDB (`mongodb://...`)

1. Install the official `mongodb` driver once inside `server/`:

```bash
cd server
npm install
cd ..
```

2. Start the server with your `MONGODB_URI`:

**PowerShell (Windows):**
```powershell
$env:MONGODB_URI = "mongodb+srv://<user>:<password>@<cluster>.mongodb.net/mediaflow?retryWrites=true&w=majority"
$env:MEDIAFLOW_SYNC_TOKEN = "optional-secret-token"
npm run history-server
```

**macOS / Linux:**
```bash
MONGODB_URI="mongodb+srv://<user>:<password>@<cluster>.mongodb.net/mediaflow?retryWrites=true&w=majority" \
MEDIAFLOW_SYNC_TOKEN="optional-secret-token" \
npm run history-server
```

For local MongoDB:
```bash
MONGODB_URI="mongodb://127.0.0.1:27017/mediaflow" npm run history-server
```

3. In MediaFlow **Settings → History sync**:
   - **Server URL:** `http://127.0.0.1:4789` (or your hosted HTTPS URL)
   - **API token (optional):** matching `MEDIAFLOW_SYNC_TOKEN` if set
   - Click **Test connection** (verifies `backend: mongodb`) and **Sync now**.

---

## Quick Start 3 — Silent Windows Auto-Start (No Terminal Needed)

Run once from PowerShell to register `server/history-server.mjs` to start hidden automatically at Windows logon using `server/.env` (defaulting to `MONGODB_URI=mongodb://localhost:27017/media-flow`):

```powershell
powershell -ExecutionPolicy Bypass -File server\install-autostart.ps1
```

To switch to MongoDB Atlas or change settings later, edit `server/.env` (see `server/.env.example`) and re-run `install-autostart.ps1`. To remove auto-start and stop the background server:

```powershell
powershell -ExecutionPolicy Bypass -File server\uninstall-autostart.ps1
```

---

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4789` | HTTP listening port |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` for LAN/Docker) |
| `MONGODB_URI` | *(unset)* | MongoDB Atlas (`mongodb+srv://...`) or local (`mongodb://...`). Uses local JSON when unset. |
| `MONGODB_DB` | `mediaflow` | MongoDB database name |
| `MONGODB_COLLECTION` | `download_history` | MongoDB collection name |
| `MEDIAFLOW_HISTORY_FILE` | `server/data/history.json` | JSON file path when `MONGODB_URI` is unset |
| `MEDIAFLOW_SYNC_TOKEN` | *(unset)* | Optional Bearer / `X-API-Key` token required on all endpoints |

---

## REST API

- `GET /health` → `{ ok: true, backend: "mongodb" | "json", count }`
- `GET /api/history?since=<epochMs>` → `{ ok: true, backend, records, deletedIds, serverTime }`
- `POST /api/history/upsert` (`{ records: [...] }`) → `{ ok: true, upserted, serverTime }`
- `DELETE /api/history/:id` → `{ ok: true, id }`
- `DELETE /api/history` → `{ ok: true, cleared: true }`
