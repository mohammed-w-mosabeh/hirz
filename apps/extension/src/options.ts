import { fetchDigest, normalizeServerUrl, TOKEN_RE } from './store.ts';
import { applyLocale, msg } from './ui.ts';

applyLocale();
const form = document.getElementById('form') as HTMLFormElement;
const urlInput = document.getElementById('server') as HTMLInputElement;
const tokenInput = document.getElementById('token') as HTMLInputElement;
const status = document.getElementById('status')!;
const disconnect = document.getElementById('disconnect') as HTMLButtonElement;

void chrome.storage.local.get(['serverUrl']).then((r) => {
  if (typeof r.serverUrl === 'string') urlInput.value = r.serverUrl;
});

const say = (text: string, cls: string) => {
  status.textContent = text;
  status.className = cls;
};

form.addEventListener('submit', (e) => {
  e.preventDefault();
  void (async () => {
    const serverUrl = normalizeServerUrl(urlInput.value);
    const token = tokenInput.value.trim();
    if (!serverUrl) return say(msg('badUrl'), 'warn');
    if (!TOKEN_RE.test(token)) return say(msg('badToken'), 'warn');
    // Access to this one server only, asked for when connecting.
    if (!(await chrome.permissions.request({ origins: [`${serverUrl}/*`] })))
      return say(msg('noPermission'), 'warn');
    say(msg('checking'), 'info');
    const r = await fetchDigest({ serverUrl, token });
    if ('error' in r) return say(msg('connectFailed', r.error), 'warn');
    await chrome.storage.local.set({ serverUrl, token, digest: r.digest, syncedAt: Date.now(), error: null });
    tokenInput.value = '';
    say(msg('connected', String(r.digest.accounts.length)), 'ok');
  })();
});

disconnect.addEventListener('click', () => {
  void chrome.storage.local.remove(['serverUrl', 'token', 'digest', 'syncedAt', 'error']).then(() => {
    urlInput.value = '';
    say(msg('disconnected'), 'info');
  });
});
