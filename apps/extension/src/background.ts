import { badgeFor, judge, pageHost } from './match.ts';
import { fetchDigest, loadSettings, loadSync } from './store.ts';

/**
 * Background worker (ADR 0047). Refreshes the digest every 6 hours and sets the toolbar badge for the
 * active tab. Page addresses are only ever compared with the local digest: nothing about browsing is sent.
 */
const ALARM = 'hirz-sync';

async function sync(): Promise<void> {
  const s = await loadSettings();
  if (!s) return;
  const r = await fetchDigest(s);
  if ('digest' in r) await chrome.storage.local.set({ digest: r.digest, syncedAt: Date.now(), error: null });
  else await chrome.storage.local.set({ error: r.error });
  for (const t of await chrome.tabs.query({ active: true })) if (t.id !== undefined) await badge(t.id, t.url);
}

async function badge(tabId: number, url: string | undefined): Promise<void> {
  const host = pageHost(url);
  const { digest } = await loadSync();
  const b = host && digest ? badgeFor(judge(digest, host)) : null;
  await chrome.action.setBadgeText({ tabId, text: b?.text ?? '' });
  if (b) await chrome.action.setBadgeBackgroundColor({ tabId, color: b.color });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM, { periodInMinutes: 360, delayInMinutes: 1 });
  void sync();
});
chrome.runtime.onStartup.addListener(() => void sync());
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) void sync();
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs.get(tabId).then((t) => badge(tabId, t.url));
});
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url || change.status === 'complete') void badge(tabId, tab.url);
});
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg === 'sync') {
    void sync().then(() => reply(true));
    return true;
  }
  return false;
});
