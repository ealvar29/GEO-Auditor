import type { Check, Finding } from '../types.js';
import { result } from './result.js';

/** Titles, headings and language are how a model chunks a page and decides what each chunk answers. */
export const contentStructure: Check = (ctx) => {
  const { title, metaDescription, headings, lang, og } = ctx.facts;
  const findings: Finding[] = [];

  if (!title) findings.push({ status: 'fail', message: 'No <title>.', fix: 'Add a descriptive, unique <title>.' });
  else if (title.length < 10 || title.length > 65) {
    findings.push({ status: 'warn', message: `The title is ${title.length} characters ("${title}").`, fix: 'Aim for 10–65 characters that name the page topic.' });
  }

  if (!metaDescription) {
    findings.push({ status: 'warn', message: 'No meta description.', fix: 'Add a one-to-two sentence summary of the page.' });
  }

  const h1s = headings.filter((h) => h.level === 1);
  if (!h1s.length) findings.push({ status: 'fail', message: 'No <h1>.', fix: 'Give the page exactly one <h1> naming its main topic.' });
  else if (h1s.length > 1) {
    findings.push({ status: 'warn', message: `${h1s.length} <h1> elements.`, fix: 'Keep one <h1>; demote the rest to <h2>.' });
  }

  const skip = headings.findIndex((h, i) => i > 0 && h.level > headings[i - 1]!.level + 1);
  if (skip > 0) {
    const [prev, cur] = [headings[skip - 1]!, headings[skip]!];
    findings.push({
      status: 'warn',
      message: `The heading outline skips a level: <h${prev.level}> "${clip(prev.text)}" is followed by <h${cur.level}> "${clip(cur.text)}".`,
      fix: 'Nest headings without skipping levels so each section has a clear parent.',
    });
  }

  // Body copy marked up as a heading muddies the outline a model uses to chunk the page.
  const paragraphHeadings = headings.filter((h) => h.text.split(' ').length > 25);
  if (paragraphHeadings.length) {
    findings.push({
      status: 'warn',
      message: `${paragraphHeadings.length} heading(s) contain paragraph-length text, e.g. <h${paragraphHeadings[0]!.level}> "${clip(paragraphHeadings[0]!.text)}".`,
      fix: 'Use headings for short section titles and <p> for body copy (style it with CSS, not heading tags).',
    });
  }

  // The parser already decoded one level of entities; any left were encoded twice at the source.
  const garbled = [['title', title], ['meta description', metaDescription]].find(([, v]) => v && /&(#\d+|#x[\da-f]+|amp|quot|apos|lt|gt);/i.test(v));
  if (garbled) {
    findings.push({
      status: 'warn',
      message: `The ${garbled[0]} is double-encoded: crawlers and AI answers see a literal "${/&[#\w]+;/.exec(garbled[1]!)![0]}" ("${clip(garbled[1]!, 60)}").`,
      fix: 'Encode the text once: the template is escaping an already-escaped value (e.g. Html.Encode on a string the CMS stored encoded).',
    });
  }

  if (!lang) findings.push({ status: 'warn', message: 'No lang attribute on <html>.', fix: 'Add lang (e.g. lang="en") so the language is unambiguous.' });
  if (!og['og:title'] || !og['og:description']) {
    findings.push({ status: 'info', message: 'Open Graph title/description incomplete (used by link previews and some AI tools).' });
  }

  if (!findings.some((f) => f.status !== 'info')) findings.push({ status: 'pass', message: 'Title, description, headings and language are in order.' });
  return result('content-structure', 'Title, headings and language', 'understandability', 2, findings);
};

const clip = (s: string, max = 70) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
