// Cloudflare Workers entry point. Static files in public/ are served by Workers Assets before
// this runs (see wrangler.toml); everything else (API, calendar feed) comes here.
import { createApp } from './app.js';
import { d1Adapter } from './db-adapters.js';
import { resendSender } from './email.js';

let app;

export default {
  fetch(request, env, ctx) {
    app ??= createApp({
      db: d1Adapter(env.DB),
      sessionSecret: env.SESSION_SECRET, // optional: otherwise generated once and stored in D1
      bootstrapAdmin: env.ADMIN_EMAIL && env.ADMIN_PASSWORD
        ? { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD, name: env.ADMIN_NAME }
        : undefined,
      tz: env.CALENDAR_TZ || 'Europe/London',
      calName: env.CALENDAR_NAME || 'Enish Events',
      // Invite and password-reset emails. Set the RESEND_API_KEY secret to turn them on.
      sendEmail: env.RESEND_API_KEY
        ? resendSender(env.RESEND_API_KEY, env.EMAIL_FROM || `${env.CALENDAR_NAME || 'Enish Events'} <calendar@enishcalender.tech>`, env.REPLY_TO || null)
        : null,
      appUrl: env.APP_URL || null,
    });
    return app.fetch(request, env, ctx);
  },
};
