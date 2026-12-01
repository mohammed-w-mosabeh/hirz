import type { ChannelConfig } from './notifications.ts';

/**
 * Apprise-style notification URLs → channel settings (PLAN §2.11, ADR 0016 amendment). Covers the
 * services Hirz can deliver to. The result still goes through `channelConfigSchema`; null = unsupported.
 *
 *   ntfy://topic · ntfy(s)://[token@]host/topic        gotify(s)://host[/path]/token
 *   discord://webhook_id/webhook_token                 slack://TokenA/TokenB/TokenC
 *   matrix(s)://token@host[:port]/!room:server         tgram://bot_token/chat_id
 *   json(s)://host[:port]/path (generic webhook)       mailto://user@example.com (email via the server)
 */
export function parseAppriseUrl(raw: string): ChannelConfig | null {
  const m = /^([a-z]+):\/\/(.+)$/i.exec(raw.trim());
  if (!m) return null;
  const scheme = m[1]!.toLowerCase();
  let rest = m[2]!;
  let user = '';
  const at = rest.lastIndexOf('@', rest.indexOf('/') === -1 ? rest.length : rest.indexOf('/'));
  if (at !== -1) {
    user = decodeURIComponent(rest.slice(0, at));
    rest = rest.slice(at + 1);
  }
  const parts = rest.split('/').filter(Boolean).map(decodeURIComponent);
  const secure = scheme.endsWith('s');
  const http = (host: string) => `${secure ? 'https' : 'http'}://${host}`;
  switch (scheme) {
    case 'ntfy':
    case 'ntfys': {
      if (parts.length === 1 && !secure && !user)
        return { type: 'ntfy', server: 'https://ntfy.sh', topic: parts[0]! };
      if (parts.length !== 2) return null;
      return { type: 'ntfy', server: http(parts[0]!), topic: parts[1]!, ...(user ? { token: user } : {}) };
    }
    case 'gotify':
    case 'gotifys': {
      if (parts.length < 2) return null;
      const token = parts.at(-1)!;
      return { type: 'gotify', server: http(parts.slice(0, -1).join('/')), token };
    }
    case 'discord':
      if (parts.length !== 2) return null;
      return { type: 'discord', url: `https://discord.com/api/webhooks/${parts[0]}/${parts[1]}` };
    case 'slack':
      if (parts.length !== 3) return null;
      return { type: 'slack', url: `https://hooks.slack.com/services/${parts.join('/')}` };
    case 'matrix':
    case 'matrixs':
      if (!user || parts.length !== 2) return null;
      return { type: 'matrix', server: http(parts[0]!), token: user, roomId: parts[1]! };
    case 'tgram':
      if (parts.length !== 2) return null;
      return { type: 'telegram', token: parts[0]!, chatId: parts[1]! };
    case 'json':
    case 'jsons':
      if (parts.length < 1) return null;
      return { type: 'webhook', url: `${http(parts[0]!)}/${parts.slice(1).join('/')}` };
    case 'mailto':
      // Hirz sends email through the server's SMTP; only the address is taken.
      if (user && parts.length === 1) return { type: 'email', to: `${user}@${parts[0]}` };
      return null;
    default:
      return null;
  }
}
