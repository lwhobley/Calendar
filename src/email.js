// Outbound email: invites and password resets.
// Sending goes through Resend (free tier: 3,000 emails/month) when RESEND_API_KEY is set.
// Without it the app still works: admins get the sign-in link to share themselves.

/** @returns {(msg: {to: {email: string, name?: string}, subject: string, html: string, text: string}) => Promise<void>} */
export function resendSender(apiKey, from) {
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

function layout({ calName, heading, intro, button, link, footer }) {
  const html = `<!doctype html><html><body style="margin:0;background:#f7eef3;font-family:Helvetica,Arial,sans-serif;color:#24121f">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7eef3;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:18px;overflow:hidden">
<tr><td style="background:#9c1a78;background:linear-gradient(120deg,#4a1580,#9c1a78 40%,#d81b60 68%,#f26a1b);padding:28px 32px;color:#ffffff">
<div style="font-size:13px;letter-spacing:.12em;text-transform:uppercase;opacity:.85">${escHtml(calName)}</div>
<div style="font-size:24px;font-weight:700;margin-top:6px">${escHtml(heading)}</div></td></tr>
<tr><td style="padding:28px 32px;font-size:16px;line-height:1.55">
${intro.map((p) => `<p style="margin:0 0 14px">${escHtml(p)}</p>`).join('')}
<p style="margin:24px 0"><a href="${escHtml(link)}" style="display:inline-block;background:#c2185b;color:#ffffff;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:10px">${escHtml(button)}</a></p>
<p style="margin:0 0 6px;font-size:13px;color:#7a6271">Or paste this link into your browser:</p>
<p style="margin:0 0 18px;font-size:13px;word-break:break-all"><a href="${escHtml(link)}" style="color:#c2185b">${escHtml(link)}</a></p>
<p style="margin:0;font-size:13px;color:#7a6271">${escHtml(footer)}</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [heading, '', ...intro, '', `${button}: ${link}`, '', footer].join('\n');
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
