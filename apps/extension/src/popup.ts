import { judge, pageHost } from './match.ts';
import { loadSettings, loadSync } from './store.ts';
import { applyLocale, el, methodNames, msg } from './ui.ts';

const ADVICE_CLASS: Record<string, string> = {
  add_2fa: 'warn',
  no_2fa_known: 'warn',
  add_passkey: 'tip',
  ok: 'ok',
  not_tracked: 'info',
};

async function render(): Promise<void> {
  applyLocale();
  const root = document.getElementById('root')!;
  root.replaceChildren();
  const settings = await loadSettings();
  if (!settings) {
    const btn = el('button', { text: msg('connect') });
    btn.addEventListener('click', () => void chrome.runtime.openOptionsPage());
    root.append(el('p', { text: msg('notConnected') }), btn);
    return;
  }
  const { digest, syncedAt, error } = await loadSync();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const host = pageHost(tab?.url);
  if (!digest) {
    root.append(el('p', { className: 'warn', text: msg(error ? 'syncFailed' : 'syncPending', error ?? '') }));
  } else if (!host) {
    root.append(el('p', { className: 'info', text: msg('notAWebsite') }));
  } else {
    const v = judge(digest, host);
    root.append(
      el('h1', { text: v.account?.domain ?? host }),
      el('p', { className: ADVICE_CLASS[v.advice], text: msg(`advice_${v.advice}`) }),
      el(
        'ul',
        {},
        el('li', {
          text: v.siteMethods?.length ? msg('siteOffers', methodNames(v.siteMethods)) : msg('siteNotListed'),
        }),
        v.passkeys
          ? el('li', { text: msg(v.passkeys === 'passwordless' ? 'passkeysLogin' : 'passkeys2fa') })
          : null,
        v.account
          ? el('li', {
              text: v.account.methods.length
                ? msg('youUse', methodNames(v.account.methods))
                : msg('youUseNone'),
            })
          : null,
      ),
      el('a', { href: `${settings.serverUrl}/accounts`, text: msg('openHirz') }),
    );
  }
  const foot = el('p', {
    className: 'foot',
    text: syncedAt ? msg('syncedAt', new Date(syncedAt).toLocaleString()) : '',
  });
  const refresh = el('button', { className: 'link', text: msg('refresh') });
  refresh.addEventListener('click', () => void chrome.runtime.sendMessage('sync').then(render));
  foot.append(' ', refresh);
  root.append(foot);
}

void render();
