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
}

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

export function extractFacts(html: string): PageFacts {
  const facts: PageFacts = { metaRobots: [], headings: [], jsonLd: [], wordCount: 0, og: {}, emptyAppRoot: false };
  walk(parse(html) as unknown as Node, false, facts);
  return facts;
}

function walk(node: Node, inNonContent: boolean, facts: PageFacts): void {
  if (node.nodeName === '#text') {
    if (!inNonContent) facts.wordCount += node.value?.match(WORD)?.length ?? 0;
    return;
  }
  const tag = node.tagName;
  if (tag) visitElement(node, tag, facts);
  const skip = inNonContent || (tag !== undefined && NON_CONTENT.has(tag));
  for (const child of node.childNodes ?? []) walk(child, skip, facts);
}

function visitElement(node: Node, tag: string, facts: PageFacts): void {
  const attr = (name: string) => node.attrs?.find((a) => a.name === name)?.value;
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

export const splitDirectives = (value: string) =>
  value
    .toLowerCase()
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean);
