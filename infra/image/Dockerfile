# syntax=docker/dockerfile:1.7
ARG NODE_VERSION=26
#
# It lives here, not at the repository root, because Railway builds any root `Dockerfile` it finds
# in place of railway.json's NIXPACKS builder: #1716 put it at the root and every Railway deploy of
# af12f59 failed (staging 2026-10-22 18:38Z, on a `--mount` flag Railway refuses), which would have
# failed the production release too. Its ignore file sits beside it as `Dockerfile.dockerignore`, the
# name BuildKit reads for a Dockerfile outside the context root, so Railway sees neither.
#
# The app-tier image for the AWS move (docs/plans/architecture/AWS-MIGRATION-PLAN.md, D-AWS6, AWS5).
# It began as a copy of railway.json / railway.worker.json / railway.admin.json — same install, same Vite
# build, same `node --import tsx` start — so the first EC2 servers ran the code Railway ran. Since PH-12 it
# starts compiled JavaScript instead (below); Railway is gone (AWS only since 2026-11-15).
#
# Two targets:
#   app      — api, worker and web (railway.json + railway.worker.json). Which role a container plays
#              comes from its command and environment, exactly as on Railway (D-RLY2 lanes,
#              RUN_SCHEDULERS_IN_PROCESS), never from a different image.
#   console  — platform console (railway.admin.json): apps/admin built, apps/admin-api started.
#
# Node from .nvmrc: NODE_VERSION below must equal it (`pnpm lint:node-version`, in CI's gates). It was pinned to
# 22 while the servers started through tsx (Node 24.10's worker thread dropped the tsx loader in production only);
# since PH-12 they run compiled JavaScript, and on 2026-12-09 every machine moved to Node 26 (LTS to 2029-04-30).
#
# The office SPA inlines its VITE_* values at build time (import.meta.env), and staging and
# production point at different Supabase projects — so `app` is built once PER ENVIRONMENT with build
# arguments, as Railway builds once per environment today. D-AWS6's "same artefact in staging and
# production" therefore holds for the server code but not the SPA bundle; Q-AWS13 in the plan
# records the runtime-config change that would make it hold for both. VITE_* values are public by
# design (they ship to every browser); no secret is ever a build argument.

FROM node:${NODE_VERSION}-bookworm-slim AS source
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
WORKDIR /app
COPY . .
# pnpm at the exact version package.json's `packageManager` names. Not corepack: Node 25+ no longer bundles it.
RUN npm install --global --no-fund --no-audit "$(node -p "require('./package.json').packageManager")"
# railway's `pnpm install --frozen-lockfile --prod=false`, filtered to what a server runs: the driver
# app (Expo/React Native) is imported by nothing here and roughly doubles the install.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod=false \
      --filter "@silvicom/api..." --filter "@silvicom/web..." \
      --filter "@silvicom/admin..." --filter "@silvicom/admin-api..."
# The servers run compiled JavaScript (PLATFORM-HARDENING-PROGRAM-PLAN PH-12, D-PH7): every package api and
# admin-api reach is compiled into its sibling dist-server/, then every compiled module is imported once with
# the servers' flags, so a module only tsx could load fails this build and not a container at 01:07. Before,
# each container compiled the whole API in memory with tsx at every start. scripts/build-server.mjs says why
# it is file by file and not one bundle.
RUN node scripts/build-server.mjs

# ---- app: api / worker / web --------------------------------------------------------------------
FROM source AS app
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ARG VITE_API_URL
ARG VITE_APP_ENVIRONMENT
ARG VITE_SENTRY_DSN
ARG VITE_SENTRY_ENVIRONMENT
ARG VITE_SENTRY_TRACES_SAMPLE_RATE
ARG VITE_SUPPORT_EMAIL
# Before the Vite build: vite.config.ts names the bundle (/version.json) by this commit.
ARG GIT_COMMIT_SHA
ARG GIT_BRANCH
RUN test -n "$VITE_SUPABASE_URL" && test -n "$VITE_SUPABASE_ANON_KEY" \
 || { echo "VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are required build arguments"; exit 1; }
RUN rm -rf apps/web/dist && pnpm --filter ./apps/web exec vite build
# ffmpeg, for the ads module's motion ads (`modules/ads/creative/motion/motionJoin.ts`; ADS-PLATFORM-V2-PLAN
# Q-APX14, ruled 2026-11-16): Debian's own build, so it is patched with the base image and carries the H.264 and
# AAC encoders Meta asks of a feed video. Not an npm package that downloads a third party's binary at install —
# this server holds ad tokens. In `app` only: the console makes no video. The join answers `ffmpeg_missing` by
# name where the program is absent, so an image built without this line refuses a motion ad and breaks nothing else.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && ffmpeg -hide_banner -encoders | grep -q libx264 \
 && ffmpeg -hide_banner -encoders | grep -qw aac
# buildInfo.ts reads these, so /api/version names the commit and branch.
ENV NODE_ENV=production GIT_COMMIT_SHA=${GIT_COMMIT_SHA} GIT_BRANCH=${GIT_BRANCH}
USER node
EXPOSE 8080
# The compiled API (PH-12). `--conditions=silvicom-server` makes each workspace package resolve to its
# dist-server/ file instead of the .ts its exports name for vite, vitest and Metro; `--enable-source-maps`
# keeps stack traces (and Sentry's) on the TypeScript lines, as tsx's did. The worker runs this image with
# the same flags and `apps/api/dist-server/worker.js` (compose.yml).
CMD ["node", "--conditions=silvicom-server", "--enable-source-maps", "apps/api/dist-server/index.js"]

# ---- console ------------------------------------------------------------------------------------
FROM source AS console
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ARG VITE_ADMIN_API_URL
ARG VITE_CUSTOMER_APP_URL
RUN rm -rf apps/admin/dist && pnpm --filter @silvicom/admin build
ARG GIT_COMMIT_SHA
ARG GIT_BRANCH
ENV NODE_ENV=production GIT_COMMIT_SHA=${GIT_COMMIT_SHA} GIT_BRANCH=${GIT_BRANCH}
USER node
WORKDIR /app/apps/admin-api
# admin-api's own default port; Railway injects PORT, and the server's compose file will too.
EXPOSE 8090
# The compiled console API (PH-12), with the app target's flags. Node itself, never pnpm: the
# container needs no package manager to start.
CMD ["node", "--conditions=silvicom-server", "--enable-source-maps", "dist-server/index.js"]
