# BillingSoft

DGII e-CF (electronic invoicing) platform for the Dominican Republic. Monorepo with a Node.js/Express backend and a React/Vite frontend, deployed independently from any other project — separate repo, domain, database, and hosting.

## Structure

- `backend/` — Node.js + TypeScript + Express API.
- `frontend/` — React + TypeScript + Vite SPA.

## Local development

Backend:

```sh
cd backend
cp .env.example .env
npm install
npm run dev      # http://localhost:4000
npm test
```

Frontend:

```sh
cd frontend
cp .env.example .env
npm install
npm run dev       # http://localhost:5173
npm test
```

With both running, the frontend's landing page calls the backend's `/api/health` endpoint and displays its status.

## Deployment

- Backend → Render (root directory: `backend`, build: `npm run build`, start: `npm start`).
- Frontend → Vercel (root directory: `frontend`, build: `npm run build`, output: `dist`).
- Database → MongoDB (Atlas), wired in once the datastore/sequence-allocation work lands.

Both hosts are connected to this repository's `main` branch and deploy automatically on push — there is no separate staging environment; which DGII environment (`testecf`/`certecf`/`ecf`) the backend talks to is controlled by a single environment variable.

## Status

Implementation is tracked in `BILLINGSOFT_IMPLEMENTATION_PLAN.md` (kept out of version control — see `.gitignore`). Currently complete: Phase 0.1 (repo scaffolding).
