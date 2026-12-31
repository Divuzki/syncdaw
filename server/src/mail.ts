import { EmailClient } from "@azure/communication-email";
import { DefaultAzureCredential } from "@azure/identity";
import type { Logger } from "pino";
import type { Config } from "./config";

export interface Mail {
  to: string;
  subject: string;
  text: string;
}
export interface Mailer {
  send(mail: Mail): Promise<void>;
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function createMailer(config: Config, log: Logger): Mailer {
  if (!config.EMAIL_FROM || !(config.EMAIL_ENDPOINT || config.EMAIL_CONNECTION_STRING)) {
    // Only reachable outside production: loadConfig insists on email there.
    return {
      async send(mail) {
        log.info({ to: mail.to, subject: mail.subject, text: mail.text }, "email (not sent, no email service set up)");
      },
    };
  }
  const client = config.EMAIL_CONNECTION_STRING
    ? new EmailClient(config.EMAIL_CONNECTION_STRING)
    : new EmailClient(config.EMAIL_ENDPOINT!, new DefaultAzureCredential());
  return {
    async send(mail) {
      // beginSend resolves once Azure has accepted the message; delivery carries on in the background.
      await client.beginSend({
        senderAddress: config.EMAIL_FROM!,
        recipients: { to: [{ address: mail.to }] },
        content: {
          subject: mail.subject,
          plainText: mail.text,
          html: `<div style="font:16px/1.5 system-ui,sans-serif;color:#17212b;max-width:480px;white-space:pre-line">${escape(mail.text)}</div>`,
        },
      });
    },
  };
}
