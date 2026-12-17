export type Lang = 'ar' | 'en';
const KEY = 'nawras:lang';
export const LANG_CHANGE_EVENT = 'nawras:lang-change';

export function getLang(): Lang {
  try { return localStorage.getItem(KEY) === 'en' ? 'en' : 'ar'; } catch { return 'ar'; }
}

export function setLang(lang: Lang) {
  try { localStorage.setItem(KEY, lang); } catch { /* storage blocked */ }
  document.documentElement.lang = lang === 'en' ? 'en' : 'ar';
  document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';
  window.dispatchEvent(new CustomEvent(LANG_CHANGE_EVENT, { detail: lang }));
}

let dictionary: Record<string, string> = {};
const ATTRS = ['placeholder', 'aria-label', 'title'] as const;

/** Translates static Arabic labels in place. Data values that match a known label are translated for display only. */
function translateElementText(node: Text) {
  const raw = node.nodeValue;
  if (!raw || !/[\u0600-\u06FF]/.test(raw)) return;
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  const match = dictionary[trimmed];
  if (!match) return;
  const leading = raw.match(/^\s*/)?.[0] || '';
  const trailing = raw.match(/\s*$/)?.[0] || '';
  node.nodeValue = leading + match + trailing;
}

function translateSubtree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) { translateElementText(root as Text); return; }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  const element = root as Element;
  if (element.nodeType === Node.ELEMENT_NODE) {
    for (const attr of ATTRS) {
      const value = element.getAttribute(attr);
      if (value && dictionary[value.trim()]) element.setAttribute(attr, dictionary[value.trim()]);
    }
    if (element instanceof HTMLOptionElement) translateElementText(element.firstChild as Text || document.createTextNode(''));
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = (node as Element).tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'INPUT' || tag === 'TEXTAREA') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let current: Node | null;
  while ((current = walker.nextNode())) {
    if (current.nodeType === Node.TEXT_NODE) translateElementText(current as Text);
    else if (current.nodeType === Node.ELEMENT_NODE) {
      const el = current as Element;
      for (const attr of ATTRS) {
        const value = el.getAttribute(attr);
        if (value && dictionary[value.trim()]) el.setAttribute(attr, dictionary[value.trim()]);
      }
    }
  }
}

let observer: MutationObserver | null = null;
/** Keeps the English UI in sync as React re-renders. Only active while the language is English. */
export async function startEnglishTranslator() {
  if (getLang() !== 'en' || observer) return;
  dictionary = (await import('../i18n/en.json')).default as Record<string, string>;
  document.documentElement.lang = 'en';
  document.documentElement.dir = 'ltr';
  translateSubtree(document.body);
  observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') translateElementText(record.target as Text);
      else record.addedNodes.forEach((node) => translateSubtree(node));
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
}
