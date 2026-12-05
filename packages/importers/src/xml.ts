import { ImportError } from './types.ts';

/**
 * Minimal XML reader for KeePass 2 exports (ADR 0021). Workers have no DOMParser, and the format only
 * needs elements, attributes, text, CDATA, comments and the five predefined + numeric entities.
 * No DTDs, no external entities: a `<!DOCTYPE` is refused rather than interpreted.
 */
export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return ENT[e] ?? m;
  });
}

const MAX_DEPTH = 64;

export function parseXml(src: string): XmlNode {
  const root: XmlNode = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [root];
  let i = 0;
  const fail = (): never => {
    throw new ImportError('invalid_file');
  };
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const top = stack[stack.length - 1]!;
    if (lt === -1) {
      top.text += decodeEntities(src.slice(i));
      break;
    }
    if (lt > i) top.text += decodeEntities(src.slice(i, lt));
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt);
      if (end === -1) fail();
      i = end + 2;
    } else if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt);
      if (end === -1) fail();
      i = end + 3;
    } else if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt);
      if (end === -1) fail();
      top.text += src.slice(lt + 9, end);
      i = end + 3;
    } else if (src.startsWith('<!', lt)) {
      fail(); // DOCTYPE / entity declarations: never expanded
    } else if (src[lt + 1] === '/') {
      const end = src.indexOf('>', lt);
      if (end === -1) fail();
      const name = src.slice(lt + 2, end).trim();
      if (stack.length < 2 || top.name !== name) fail();
      stack.pop();
      i = end + 1;
    } else {
      const m = /^<([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/.exec(
        src.slice(lt, lt + 4096),
      );
      if (!m) fail();
      // No prototype: attribute names come from the file (`__proto__`, `constructor`).
      const node: XmlNode = {
        name: m![1]!,
        attrs: Object.create(null) as Record<string, string>,
        children: [],
        text: '',
      };
      for (const a of m![2]!.matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
        node.attrs[a[1]!] = decodeEntities(a[2] ?? a[3] ?? '');
      top.children.push(node);
      if (!m![3]) {
        if (stack.length > MAX_DEPTH) fail();
        stack.push(node);
      }
      i = lt + m![0].length;
    }
  }
  if (stack.length !== 1 || root.children.length !== 1) fail();
  return root.children[0]!;
}

export const child = (n: XmlNode | undefined, name: string) => n?.children.find((c) => c.name === name);
export const childrenNamed = (n: XmlNode | undefined, name: string) =>
  n?.children.filter((c) => c.name === name) ?? [];
