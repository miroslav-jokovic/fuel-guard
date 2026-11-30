import { initColorScheme } from "@/composables/useColorScheme";
import { initTextSize } from "@/composables/useTextSize";
import { createApp } from "vue";
import * as Sentry from "@sentry/vue";
import { createPinia } from "pinia";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { QUERY_DEFAULTS } from "@silvicom/ui";
import App from "@/App.vue";
import { router } from "@/router";
import { listenForNotificationTaps } from "@/lib/webPush";
import { listenForInstallOffer } from "@/lib/installApp";
import "@vuepic/vue-datepicker/dist/main.css";
import "@/style.css"; // after the datepicker CSS so token overrides win

// Replay the stored colour-scheme override before first paint (D-DS2b).
initColorScheme();
// …and the stored text size (TEXT-SIZE-PLAN.md D-TS1); the 112.5 % default needs no script.
initTextSize();
// A tapped chat notification while the app is open goes there through the router (public/sw.js, CH10).
listenForNotificationTaps(router);
// Before the app mounts: the browser offers an install once per load, early (lib/installApp.ts, D-WP15).
listenForInstallOffer();

const app = createApp(App);

// Sentry error monitoring — no-op unless VITE_SENTRY_DSN is set, so dev/preview builds are unaffected.
// Errors-only by default (tracesSampleRate 0); no PII collected. Mirrors the API's @sentry/node setup.
if (import.meta.env.VITE_SENTRY_DSN) {
  Sentry.init({
    app,
    dsn: import.meta.env.VITE_SENTRY_DSN,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT ?? import.meta.env.MODE,
    tracesSampleRate: Number(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE ?? 0),
    sendDefaultPii: false,
  });
}

app
  .use(createPinia())
  .use(router)
  // A missing record is asked about once, not four times (F21, `NotFoundError` in `@silvicom/ui`).
  .use(VueQueryPlugin, { queryClientConfig: { defaultOptions: QUERY_DEFAULTS } })
  .mount("#app");
