/**
 * The few WebExtension APIs Hirz uses (`chrome.*`, which Firefox also provides in MV3). Declared here so
 * the extension needs no extra type package.
 */
declare namespace chrome {
  namespace runtime {
    const lastError: { message?: string } | undefined;
    const onInstalled: { addListener(cb: () => void): void };
    const onStartup: { addListener(cb: () => void): void };
    const onMessage: {
      addListener(cb: (msg: unknown, sender: unknown, reply: (r: unknown) => void) => boolean | void): void;
    };
    function sendMessage(msg: unknown): Promise<unknown>;
    function openOptionsPage(): Promise<void>;
  }
  namespace storage {
    const local: {
      get(keys: string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string[]): Promise<void>;
    };
  }
  namespace alarms {
    function create(name: string, info: { periodInMinutes: number; delayInMinutes?: number }): void;
    const onAlarm: { addListener(cb: (a: { name: string }) => void): void };
  }
  namespace tabs {
    interface Tab {
      id?: number;
      url?: string;
      active: boolean;
    }
    function query(q: { active?: boolean; currentWindow?: boolean }): Promise<Tab[]>;
    function get(id: number): Promise<Tab>;
    function create(p: { url: string }): Promise<Tab>;
    const onActivated: { addListener(cb: (i: { tabId: number }) => void): void };
    const onUpdated: {
      addListener(cb: (tabId: number, change: { url?: string; status?: string }, tab: Tab) => void): void;
    };
  }
  namespace action {
    function setBadgeText(d: { text: string; tabId?: number }): Promise<void>;
    function setBadgeBackgroundColor(d: { color: string; tabId?: number }): Promise<void>;
    function setTitle(d: { title: string; tabId?: number }): Promise<void>;
  }
  namespace permissions {
    function request(p: { origins: string[] }): Promise<boolean>;
    function contains(p: { origins: string[] }): Promise<boolean>;
  }
  namespace i18n {
    function getMessage(name: string, subs?: string | string[]): string;
    function getUILanguage(): string;
  }
}
