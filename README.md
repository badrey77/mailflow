# MailFlow

A small, self-hosted system for incoming mail: paper mail is scanned, a BPMN process routes each document through the right people, and it ends up filed in a searchable document store. Everything runs in one Docker container.

```
 scanner / upload ──► Classify & index (clerk) ──► Handle mail (department) ──► Archive to storage ──► done
                         │   ▲        ▲                    │
                         ▼   │        └──── wrong dept ────┘
                    Rescan (scanner)
                         info only ──────────────────────────► Archive to storage
```

## Try it in the browser (GitHub Codespaces)

On the repo page click **Code → Codespaces → Create codespace on main**. After about a minute MailFlow opens in a new tab (port 8080). Sign in as `admin` / `admin` or a demo user (`scan`, `clerk`, `finance`, `hr`, `legal` / `password`). Logs: `tail -f /tmp/mailflow.log`.

## Quick start (Docker)

```bash
cp .env.example .env          # set ADMIN_PASSWORD and JWT_SECRET
mkdir -p hotfolder && sudo chown 1000:1000 hotfolder
docker compose up -d --build
```

Open http://localhost:8080 and sign in as `admin` with your `ADMIN_PASSWORD`.
With `SEED_DEMO_USERS=true`, the first start also creates `scan`, `clerk`, `finance`, `hr` and `legal` (password `password`). Set it to `false` for production, or disable those users in **Users & departments**.

## What's inside

| Part | What it does |
|---|---|
| **BPMN runtime** (`src/runtime.js`) | Runs BPMN 2.0 models with [bpmn-engine](https://github.com/paed01/bpmn-engine). Supports user tasks, service tasks, exclusive gateways and loops. Engine state is saved to SQLite after every step, so running processes survive restarts and are resumed on startup. |
| **Task management** | Each user task becomes a task with a candidate group and an optional assignee. Users claim, release and complete tasks; admins can reassign them. |
| **Forms** (`forms/*.json`) | Forms are defined in JSON and linked to tasks through `camunda:formKey`. They support validation, conditional fields (`showIf`, `requiredIf`), routing fields that drive gateways, comments and file uploads. |
| **Screens** | My work (inbox), the task screen with document preview, Scan & upload, Storage (year/type tree plus search), the document detail screen with its audit trail, the Process monitor (live BPMN diagram with the current step highlighted), and Users & departments. |
| **Storage** | Files are stored on the `/data` volume: `inbox/` while in progress, then `archive/<year>/<type>/<REF>_<subject>.pdf`. Each file gets a SHA-256 checksum. Replaced scans are kept in `inbox/replaced/`. |
| **Scanner hot folder** | Any file dropped into `./hotfolder` is ingested automatically. A subfolder name is recorded as the source (for example, `hotfolder/reception/scan.pdf` is recorded as `hotfolder:reception`). Unsupported files go to `_failed/`. |

## Users, roles and departments

Groups are either **roles** or **departments**:

- `admin` can do everything, including managing users and departments and cancelling workflows.
- `scanner` uploads documents and handles *Rescan* tasks.
- `clerk` classifies, indexes and routes mail, and can see the process monitor.
- **Departments** (Finance, HR, Legal, Management…, managed in the UI) receive *Handle mail* tasks. The task's candidate group is `${department}`, the department the clerk picked.

Admins, clerks and scanners see all documents. Department users see only their department's documents and the documents they worked on.

## Changing the process

The BPMN file and forms are mounted into the container (`app/processes`, `app/forms`), so you can edit them and run `docker compose restart app`.

- Open `app/processes/mail-intake.bpmn` in the **Camunda Modeler** (free). The model uses the Camunda 7 attributes `camunda:candidateGroups`, `camunda:assignee` and `camunda:formKey`.
- Candidate groups and assignees can use variables: `${department}`.
- Gateways use expressions such as `${environment.variables.route_handle}`. A form field with `"route": true` creates one boolean variable per option (`route_handle`, `route_archive`, `route_rescan`).
- Service tasks use `implementation="${environment.services.archiveDocument}"`. Add more services in `makeServices()` in `src/runtime.js`, for example to send e-mail or call an ERP.
- Instances that are already running continue on the definition they started with, because their state is stored. Only new documents use the changed model.

Form field reference:

```json
{ "name": "department", "label": "Department", "type": "select",
  "optionsSource": "departments",        // or "options": [{ "value": "...", "label": "..." }]
  "showIf": { "route": "handle" }, "requiredIf": { "route": "handle" },
  "document": true }                     // also store the value in the document's index data
```
Field types are `text`, `textarea`, `select`, `radio`, `date`, `checkbox` and `file` (`"replacesDocument": true` makes the upload replace the scan). `"comment": true` stores the text in the audit trail instead of as a variable. `"default": "today"` works for dates.

## Operations

- **Backup:** run `docker compose exec app node src/backup.js` (writes a consistent DB copy to `/data/backups/`), then back up the `mailflow-data` volume, which also holds the archived files:
  `docker run --rm -v mailflow_mailflow-data:/d -v $PWD:/b alpine tar czf /b/mailflow-data.tgz -C /d .`
- **HTTPS:** put it behind a reverse proxy (Caddy, Traefik, nginx) and set `COOKIE_SECURE=true`.
- **Logs:** `docker compose logs -f app`
- **Scale:** SQLite is fine for a small team (tens of users, thousands of documents per month). If you outgrow it, the data access is kept in plain SQL to make a move to PostgreSQL easy.

## Local development (without Docker)

```bash
cd app && npm install && npm start     # http://localhost:8080, data in app/data/
```

## API (all JSON, cookie session)

`POST /api/login` · `GET /api/tasks?scope=mine|group|all` · `POST /api/tasks/:id/claim|unclaim|complete` · `POST /api/documents` (multipart `files`) · `GET /api/documents?q=&status=&year=&docType=&department=` · `GET /api/documents/:id/file` · `GET /api/storage/tree` · `GET /api/instances/:id` · `GET /api/processes/:id/xml` · `GET|POST|PATCH /api/users`
