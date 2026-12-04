/** Small DOM helpers: text only, never HTML strings. */
export const msg = (name: string, subs?: string | string[]) => chrome.i18n.getMessage(name, subs) || name;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { className?: string; text?: string; href?: string } = {},
  ...children: (Node | null)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (props.className) e.className = props.className;
  if (props.text !== undefined) e.textContent = props.text;
  if (props.href && e instanceof HTMLAnchorElement) {
    e.href = props.href;
    e.target = '_blank';
    e.rel = 'noopener noreferrer';
  }
  for (const c of children) if (c) e.append(c);
  return e;
}

/** Page language and direction follow the browser UI language. */
export function applyLocale(): void {
  const lang = chrome.i18n.getUILanguage();
  document.documentElement.lang = lang;
  document.documentElement.dir = lang.toLowerCase().startsWith('ar') ? 'rtl' : 'ltr';
  for (const n of document.querySelectorAll<HTMLElement>('[data-msg]')) n.textContent = msg(n.dataset.msg!);
}

const METHOD_MSG: Record<string, string> = {
  sms: 'methodSms',
  email: 'methodEmail',
  totp: 'methodTotp',
  push: 'methodPush',
  hardware_key: 'methodKey',
  u2f: 'methodKey',
  passkey: 'methodPasskey',
  call: 'methodCall',
  custom_software: 'methodApp',
  custom_hardware: 'methodKey',
};
export const methodNames = (ms: string[]) =>
  [...new Set(ms.map((m) => msg(METHOD_MSG[m] ?? 'methodOther')))].join(', ');
