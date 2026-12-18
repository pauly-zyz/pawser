import nodemailer from "nodemailer";

export interface Mailer {
  sendMagicLink(to: string, link: string): Promise<void>;
}

export function createMailer(smtpUrl: string | undefined, from: string, log: (msg: string) => void): Mailer {
  if (!smtpUrl) {
    return {
      async sendMagicLink(to, link) {
        // Development fallback: no SMTP configured, print the link.
        log(`[dev] magic link for ${to}: ${link}`);
      },
    };
  }
  const transport = nodemailer.createTransport(smtpUrl);
  return {
    async sendMagicLink(to, link) {
      await transport.sendMail({
        from,
        to,
        subject: "Your Pawser sign-in link 🐾",
        text: `Woof! Click to sign in to Pawser:\n\n${link}\n\nThis link expires in 15 minutes. If you did not ask for it, ignore this email.`,
        html: `<div style="font-family:sans-serif;background:#fdf6ec;padding:24px;color:#4a3426">
          <h2 style="color:#c8641e">Woof! 🐾</h2>
          <p>Click the button to sign in to Pawser.</p>
          <p><a href="${link}" style="background:#d9772b;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none">Sign in</a></p>
          <p style="font-size:12px;color:#8a6a55">This link expires in 15 minutes. If you did not ask for it, ignore this email.</p></div>`,
      });
    },
  };
}
