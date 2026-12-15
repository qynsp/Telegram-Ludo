# EthioLudo Arena — Deployment & Telegram Bot Guide

## 1. Neon PostgreSQL Setup
1. Create a free or production PostgreSQL database at [neon.tech](https://neon.tech).
2. Copy the pooled connection string (`postgresql://USER:PASSWORD@HOST/DB?sslmode=require`).
3. On startup, `server.ts` automatically executes idempotent SQL migrations from `src/db/migrations/0001_initial.sql`.

## 2. Render Web Service Deployment
1. Push this repository to GitHub and connect it in Render (`New + -> Blueprint` using `render.yaml`, or `Web Service`).
2. **Build Command**: `npm install && npm run build`
3. **Start Command**: `npm start`
4. **Health Check Path**: `/api/health`
5. Configure Environment Variables in Render:
   - `NODE_ENV=production`
   - `DATABASE_URL=<Neon connection string>`
   - `TELEGRAM_BOT_TOKEN=<Bot token from @BotFather>`
   - `TELEGRAM_BOT_USERNAME=<Bot username without @>`
   - `JWT_SECRET=<32+ char random secret>`
   - `ADMIN_INITIAL_USERNAME=admin`
   - `ADMIN_INITIAL_PASSWORD=<strong admin password>`
   - `ALLOW_PREVIEW_AUTH=false`

## 3. Creating & Connecting the Telegram Bot Mini App
1. Open `@BotFather` in Telegram and run `/newbot`.
2. Copy the generated `TELEGRAM_BOT_TOKEN` into your Render environment variables.
3. Run `/newapp` (or `/setmenubutton`) in `@BotFather`, select your bot, and set the Web App URL to your deployed Render HTTPS URL (e.g., `https://ethioludo-arena.onrender.com`).
4. Players open your bot -> tap the **Play Ludo** menu button -> Telegram supplies signed `initData`, which the backend verifies via HMAC-SHA256 before issuing a session token.
5. For Private Room deep links, share `https://t.me/<BOT_USERNAME>?startapp=room_<ROOM_CODE>` or the web URL `https://<APP_DOMAIN>/?room=<ROOM_CODE>`.

## 4. Admin Dashboard Access
- Navigate to `https://<APP_DOMAIN>/admin` (separate from the player Mini App).
- Sign in with `ADMIN_INITIAL_USERNAME` / `ADMIN_INITIAL_PASSWORD`, or claim the initial Super Admin account on first run if `ADMIN_INITIAL_PASSWORD` is unset.
- Real-money gameplay and cash withdrawals remain disabled (`real_money_enabled = false`) by default until Ethiopian legal and regulatory approvals are confirmed.
