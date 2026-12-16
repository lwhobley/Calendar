// Outbound email: invites and password resets.
// Sending goes through Resend (free tier: 3,000 emails/month) when RESEND_API_KEY is set.
// Without it the app still works: admins get the sign-in link to share themselves.

/** @returns {(msg: {to: {email: string, name?: string}, subject: string, html: string, text: string}) => Promise<void>} */
export function resendSender(apiKey, from, replyTo = null) {
  return async ({ to, subject, html, text }) => {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [to.name ? `${to.name.replace(/[<>"]/g, '')} <${to.email}>` : to.email],
        subject,
        html,
        text,
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
    });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json()).message || ''; } catch { /* not json */ }
      throw new Error(`Email could not be sent (${res.status}${detail ? `: ${detail}` : ''})`);
    }
  };
}

const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function layout({ calName, heading, intro, button, link, footer, rows = [], changes = [], accent = '#a3192b', showLink = true }) {
  const logo = (() => { try { return `${new URL(link).origin}/brand/enish-logo-light.png`; } catch { return null; } })();
  const html = `<!doctype html><html><body style="margin:0;background:#f7eef3;font-family:Helvetica,Arial,sans-serif;color:#24121f">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7eef3;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:18px;overflow:hidden">
<tr><td style="background:#3d0a15;background:linear-gradient(120deg,#120607,#3d0a15 45%,#741326 80%,#a3192b);padding:26px 32px;color:#ffffff">
${logo ? `<img src="${escHtml(logo)}" alt="ENISH" width="120" height="28" style="display:block;border:0;height:28px;width:auto;margin-bottom:12px;color:#c9a45c;font-weight:700;letter-spacing:.2em">` : ''}<div style="font-size:12px;letter-spacing:.18em;text-transform:uppercase;color:#c9a45c">${escHtml(calName)}</div>
<div style="font-size:24px;font-weight:700;margin-top:6px">${escHtml(heading)}</div></td></tr>
<tr><td style="padding:28px 32px;font-size:16px;line-height:1.55">
${intro.map((p) => `<p style="margin:0 0 14px">${escHtml(p)}</p>`).join('')}
${rows.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 8px;border-left:4px solid ${accent};background:#faf5f8;border-radius:8px">
${rows.map(([k, v]) => `<tr><td style="padding:7px 12px;font-size:13px;color:#7a6271;white-space:nowrap;vertical-align:top;width:84px">${escHtml(k)}</td><td style="padding:7px 12px 7px 0;font-size:15px;white-space:pre-wrap">${escHtml(v)}</td></tr>`).join('')}
</table>` : ''}
${changes.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 8px;border-collapse:collapse">
${changes.map(([k, a, b]) => `<tr><td style="padding:8px 10px 8px 0;font-size:13px;color:#7a6271;vertical-align:top;width:84px;border-bottom:1px solid #f0e4ea">${escHtml(k)}</td><td style="padding:8px 0;font-size:15px;border-bottom:1px solid #f0e4ea;white-space:pre-wrap"><span style="color:#9a8792;text-decoration:line-through">${escHtml(a)}</span><br><b>${escHtml(b)}</b></td></tr>`).join('')}
</table>` : ''}
<p style="margin:24px 0"><a href="${escHtml(link)}" style="display:inline-block;background:#a3192b;color:#ffffff;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:10px">${escHtml(button)}</a></p>
${showLink ? `<p style="margin:0 0 6px;font-size:13px;color:#7a6271">Or paste this link into your browser:</p>
<p style="margin:0 0 18px;font-size:13px;word-break:break-all"><a href="${escHtml(link)}" style="color:#a3192b">${escHtml(link)}</a></p>` : ''}
<p style="margin:0;font-size:13px;color:#7a6271">${escHtml(footer)}</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [
    heading, '', ...intro,
    ...(rows.length ? ['', ...rows.map(([k, v]) => `${k}: ${v}`)] : []),
    ...(changes.length ? ['', ...changes.map(([k, a, b]) => `${k}: ${a} → ${b}`)] : []),
    '', `${button}: ${link}`, '', footer,
  ].join('\n');
  return { html, text };
}

export function inviteEmail({ calName, name, invitedBy, link, appUrl }) {
  return {
    subject: `You've been added to the ${calName} calendar`,
    ...layout({
      calName,
      heading: `Welcome, ${name}`,
      intro: [
        `${invitedBy} has added you to the ${calName} management calendar, where the team keeps every event, booking and special in one place.`,
        'Choose your password to sign in. After that you can sign in any time at ' + appUrl + ', and add the calendar to your phone from "Sync to phone".',
      ],
      button: 'Set your password',
      link,
      footer: 'This link works once and expires in 7 days. If it expires, ask an admin to send a new one.',
    }),
  };
}

export function resetEmail({ calName, name, link }) {
  return {
    subject: `Reset your ${calName} password`,
    ...layout({
      calName,
      heading: 'Reset your password',
      intro: [`Hi ${name}, someone (hopefully you) asked to reset your password for the ${calName} calendar.`],
      button: 'Choose a new password',
      link,
      footer: "This link works once and expires in 1 hour. If you didn't ask for this, you can ignore this email. Your password won't change.",
    }),
  };
}

const CAT_COLORS = {
  'live-music': '#7c3aed', 'dj-night': '#db2777', brunch: '#d97706', dining: '#dc2626', 'private-hire': '#0284c7',
  sports: '#16a34a', cultural: '#ea580c', staff: '#475569', other: '#0d9488',
};

/** Notification to other staff that an event was added or changed. */
export function eventEmail({ calName, actor, kind, ev, rows, changes, link }) {
  const added = kind === 'added';
  return {
    subject: added ? `New event: ${ev.title}` : `Updated: ${ev.title}`,
    ...layout({
      calName,
      heading: ev.title,
      intro: [added ? `${actor} added a new event to the calendar.` : `${actor} made changes to this event:`],
      rows: added ? rows : [],
      changes: added ? [] : changes,
      accent: CAT_COLORS[ev.category] || '#a3192b',
      button: 'Open in the calendar',
      link,
      showLink: false,
      footer: "You're getting this because you're on the Enish Events team. To stop these emails, untick \"Email me when events change\" under Account.",
    }),
  };
}
