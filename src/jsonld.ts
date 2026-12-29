export type JsonLdNode = Record<string, unknown>;

export interface ParsedJsonLd {
  /** Every object carrying an @type, at any depth (inside @graph, arrays, or nested properties). */
  nodes: JsonLdNode[];
  /** 1-based indexes of blocks that are not valid JSON. */
  invalidBlocks: number[];
}

export function parseJsonLd(blocks: string[]): ParsedJsonLd {
  const nodes: JsonLdNode[] = [];
  const invalidBlocks: number[] = [];
  blocks.forEach((raw, i) => {
    try {
      collect(JSON.parse(stripWrappers(raw)), nodes);
    } catch {
      invalidBlocks.push(i + 1);
    }
  });
  return { nodes, invalidBlocks };
}

export function typesOf(node: JsonLdNode): string[] {
  const t = node['@type'];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === 'string');
}

export const isType = (node: JsonLdNode, ...types: string[]) => typesOf(node).some((t) => types.includes(t));

/** Values that may be a single item or an array, as schema.org allows almost everywhere. */
export const many = (value: unknown): unknown[] => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);

// CMS templates sometimes wrap JSON-LD in CDATA or HTML comments.
const stripWrappers = (raw: string) =>
  raw
    .trim()
    .replace(/^<!--|-->$/g, '')
    .replace(/^\s*\/\/\s*<!\[CDATA\[|\/\/\s*\]\]>\s*$/g, '');

function collect(value: unknown, out: JsonLdNode[], depth = 0): void {
  if (depth > 20 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) return value.forEach((v) => collect(v, out, depth + 1));
  const node = value as JsonLdNode;
  if (node['@type'] !== undefined) out.push(node);
  for (const v of Object.values(node)) collect(v, out, depth + 1);
}
