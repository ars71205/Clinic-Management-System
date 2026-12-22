# Personalized Clinic Management System (India)

A 100% free, zero-investment, white-label Clinic Management System designed for small Indian clinics. Built to be **doctor user-centric** and **ready to deploy for any doctor customer** — either locally or 24/7 online for ₹0 using **Render Free + Turso Free Cloud SQLite**.

## Deploy Online 100% Free (No Credit Card Required)

Because free cloud hosts like Render wipe local disk files on restart, this app supports **Turso** (free cloud SQLite, 5 GB storage, no credit card) and stores uploaded lab reports (`<= 5 MB`) directly in the database so patient records never get wiped.

### Step 1: Create a Free Turso Database (2 minutes)
1. Sign up at [turso.tech](https://turso.tech) (free, no credit card).
2. Create a database (e.g., `clinic-db`).
3. Copy your **Database URL** (`libsql://...turso.io`) and generate an **Auth Token**.

### Step 2: Push Code to GitHub
Push this repository to your GitHub account (`.gitignore` already excludes `node_modules`, `.env`, and local SQLite files).

### Step 3: Deploy on Render Free (2 minutes)
1. Sign up at [render.com](https://render.com) (free, no credit card).
2. Click **New + → Blueprint** (or **Web Service**) and connect your GitHub repo.
   - `render.yaml` is already configured with:
     - **Build Command**: `npm run render-build`
     - **Start Command**: `npm start`
     - **Health Check**: `/api/health`
3. Add the two Environment Variables in Render:
   - `TURSO_DATABASE_URL` = your Turso `libsql://...` URL
   - `TURSO_AUTH_TOKEN` = your Turso token
4. Deploy! Open your `https://your-clinic.onrender.com` link — the **First-Run Setup Wizard** will greet the doctor to configure their clinic name, profile, timings, fee (`₹`), and UPI ID. Once completed, setup locks permanently and patients can register right away.

*(Tip: Render's free tier spins down after 15 minutes of inactivity and wakes up in ~30 seconds on the next request.)*

## Running Locally

```bash
# Development mode (Server on :5000 + Vite Client on :5173)
npm run dev

# Production build & single-server start on :5000
npm run build
npm start
```

Locally, if `TURSO_DATABASE_URL` is not set, the server automatically uses `server/data/clinic.sqlite`.
