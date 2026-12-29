import { parse } from 'parse5';

export interface PageFacts {
  lang?: string;
  title?: string;
  metaDescription?: string;
  /** Lower-cased directives from every `<meta name="robots">`. */
  metaRobots: string[];
  canonical?: string;
  headings: { level: number; text: string }[];
  /** Raw contents of each `<script type="application/ld+json">`. */
  jsonLd: string[];
  /** Words a crawler sees WITHOUT running JavaScript. */
  wordCount: number;
  og: Record<string, string>;
  /** An empty `#root`/`#app`/`#__next` mount point: the content is rendered client-side. */
  emptyAppRoot: boolean;
  /** Schema.org types declared as microdata (`itemtype`), the other valid structured-data format. */
  microdataTypes: string[];
  /** Up to 3 prices shown in the visible content, e.g. "$25.10". */
  prices: string[];
  /** Hints that this is a product page even without markup (analytics product attributes, add-to-cart). */
  productSignals: string[];
  /** First value of each analytics product attribute, e.g. { sku: "8SFSCW135" }: seed values for a fix. */
  productAttrs: Record<string, string>;
  /** Links to the brand's social profiles: the `sameAs` of an Organization. */
  socialLinks: string[];
}

const SOCIAL = /^https?:\/\/(?:www\.)?(?:linkedin\.com|facebook\.com|x\.com|twitter\.com|youtube\.com|instagram\.com|tiktok\.com|pinterest\.com)\//i;

// Structural view of a parse5 node; avoids coupling to parse5's internal type names.
interface Node {
  nodeName: string;
  tagName?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: Node[];
  value?: string;
}

const NON_CONTENT = new Set(['script', 'style', 'noscript', 'template', 'head', 'svg']);
const APP_ROOT_IDS = new Set(['root', 'app', '__next', '__nuxt', 'svelte']);
const WORD = /\p{L}[\p{L}\p{N}'’-]*/gu;
const PRICE = /(?:[$€£]\s?\d{1,3}(?:[,.]\d{3})*(?:[.,]\d{2})|\d{1,3}(?:[,.]\d{3})*[.,]\d{2}\s?(?:€|USD|EUR|GBP))/g;
const ADD_TO_CART = /\badd to (?:cart|basket|bag)\b/i;

export function extractFacts(html: string): PageFacts {
  const facts: PageFacts = {
    metaRobots: [], headings: [], jsonLd: [], wordCount: 0, og: {}, emptyAppRoot: false,
    microdataTypes: [], prices: [], productSignals: [], productAttrs: {}, socialLinks: [],
  };
  walk(parse(html) as unknown as Node, false, facts);
  if (facts.og['og:type']?.toLowerCase().includes('product')) addSignal(facts, 'og:type=product');
  return facts;
}

function walk(node: Node, inNonContent: boolean, facts: PageFacts): void {
  if (node.nodeName === '#text') {
    if (inNonContent || !node.value) return;
    facts.wordCount += node.value.match(WORD)?.length ?? 0;
    if (facts.prices.length < 3) facts.prices.push(...(node.value.match(PRICE) ?? []).slice(0, 3 - facts.prices.length));
    if (ADD_TO_CART.test(node.value)) addSignal(facts, '"add to cart" text');
    return;
  }
  const tag = node.tagName;
  if (tag) visitElement(node, tag, facts);
  const skip = inNonContent || (tag !== undefined && NON_CONTENT.has(tag));
  for (const child of node.childNodes ?? []) walk(child, skip, facts);
}

function visitElement(node: Node, tag: string, facts: PageFacts): void {
  const attr = (name: string) => node.attrs?.find((a) => a.name === name)?.value;
  for (const a of node.attrs ?? []) {
    if (a.name === 'itemtype') {
      for (const t of a.value.split(/\s+/)) {
        const type = t.split('/').pop();
        if (type && !facts.microdataTypes.includes(type)) facts.microdataTypes.push(type);
      }
    }
    // e.g. Cambro's data-ga-product-sku: the page labels its product for analytics, not for AI.
    // Not product-id: listings and cart widgets carry ids on pages that are not product pages.
    const productAttr = /^data-[\w-]*product-(sku|name|price)$/.exec(a.name);
    if (productAttr) {
      addSignal(facts, a.name);
      if (a.value.trim()) facts.productAttrs[productAttr[1]!] ??= a.value.trim();
    }
  }
  if (tag === 'a') {
    const href = attr('href');
    if (href && SOCIAL.test(href) && !facts.socialLinks.includes(href) && facts.socialLinks.length < 10) facts.socialLinks.push(href);
  }
  switch (tag) {
    case 'html':
      facts.lang = attr('lang')?.trim() || undefined;
      break;
    case 'title':
      facts.title ??= collapse(textOf(node));
      break;
    case 'meta': {
      const name = attr('name')?.toLowerCase();
      const property = attr('property')?.toLowerCase();
      const content = attr('content') ?? '';
      if (name === 'description') facts.metaDescription ??= content.trim();
      if (name === 'robots') facts.metaRobots.push(...splitDirectives(content));
      if (property?.startsWith('og:')) facts.og[property] = content.trim();
      break;
    }
    case 'link':
      if (attr('rel')?.toLowerCase().split(/\s+/).includes('canonical')) facts.canonical ??= attr('href')?.trim();
      break;
    case 'script':
      if (attr('type')?.toLowerCase().trim() === 'application/ld+json') facts.jsonLd.push(textOf(node));
      break;
    case 'div': {
      const id = attr('id');
      if (id && APP_ROOT_IDS.has(id) && !(node.childNodes ?? []).some((c) => c.tagName)) facts.emptyAppRoot = true;
      break;
    }
    default:
      if (/^h[1-6]$/.test(tag)) facts.headings.push({ level: Number(tag[1]), text: collapse(textOf(node)) });
  }
}

function textOf(node: Node): string {
  if (node.nodeName === '#text') return node.value ?? '';
  return (node.childNodes ?? []).map(textOf).join('');
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

function addSignal(facts: PageFacts, signal: string): void {
  if (!facts.productSignals.includes(signal)) facts.productSignals.push(signal);
}

export const splitDirectives = (value: string) =>
  value
    .toLowerCase()
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean);
