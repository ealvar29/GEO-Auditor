import { isType, many, parseJsonLd, type JsonLdNode } from '../jsonld.js';
import type { Check, Finding } from '../types.js';
import { result } from './result.js';

const ID_FIELDS = ['sku', 'mpn', 'gtin', 'gtin8', 'gtin12', 'gtin13', 'gtin14'];

/**
 * Product pages only. AI shopping answers quote name, price, availability and identifiers; when
 * those are not declared, the model infers them from layout text or prefers a clearer competitor.
 */
export const commerce: Check = (ctx) => {
  const title = 'Product data for AI shopping answers';
  const { facts } = ctx;
  const products = parseJsonLd(facts.jsonLd).nodes.filter((n) => isType(n, 'Product', 'ProductGroup'));
  const microdataProduct = facts.microdataTypes.some((t) => t === 'Product' || t === 'ProductGroup');
  const signals = facts.productSignals;

  if (!products.length && !microdataProduct && !signals.length) {
    return result('commerce', title, 'understandability', 0, [{ status: 'info', message: 'No product signals on this page; commerce checks skipped.' }]);
  }

  if (!products.length) {
    if (microdataProduct) {
      return result('commerce', title, 'understandability', 3, [
        {
          status: 'warn',
          message: 'Product is declared as microdata only; its fields could not be validated.',
          fix: 'Emit Product as JSON-LD from the product template: easier to validate and maintain than microdata spread through the markup.',
        },
      ]);
    }
    const shown = facts.prices.length ? `A price is shown on the page (${facts.prices[0]}) but` : 'The page looks like a product page';
    return result('commerce', title, 'understandability', 3, [
      {
        status: 'fail',
        message: `${shown} no Product markup declares it. Signals: ${signals.join(', ') || 'price text'}.`,
        fix: 'Add Product JSON-LD to the product template: name, image, brand, sku/gtin, and offers (price, priceCurrency, availability), generated from the product record.',
      },
    ]);
  }

  return result('commerce', title, 'understandability', 3, validateProduct(products[0]!, facts.prices));
};

function validateProduct(product: JsonLdNode, shownPrices: string[]): Finding[] {
  const findings: Finding[] = [];
  const missing = (fields: string[]) => fields.filter((f) => !hasValue(product[f]));

  // A ProductGroup carries offers on its variants.
  const offers = [...many(product['offers']), ...many(product['hasVariant']).flatMap((v) => many((v as JsonLdNode)?.['offers']))].filter(
    (o): o is JsonLdNode => !!o && typeof o === 'object',
  );

  if (!hasValue(product['name'])) findings.push({ status: 'fail', message: 'Product has no name.', fix: 'Add "name" to the Product markup.' });

  // Manufacturers selling through distributors show no price; an offer-less Product is right for them.
  if (!offers.length && shownPrices.length) {
    findings.push({
      status: 'fail',
      message: `A price is shown on the page (${shownPrices[0]}) but the Product declares no offers.`,
      fix: 'Add "offers" with price, priceCurrency and availability.',
    });
  } else if (!offers.length) {
    findings.push({
      status: 'warn',
      message: 'Product declares no offers. Fine for a manufacturer that does not sell direct; AI answers then cannot quote a price or where to buy.',
      fix: 'If a list price or "where to buy" exists, declare it in "offers".',
    });
  } else {
    const offer = offers[0]!;
    const price = offer['price'] ?? offer['lowPrice'];
    if (!hasValue(price) || !hasValue(offer['priceCurrency'])) {
      findings.push({ status: 'fail', message: 'The offer lacks price or priceCurrency.', fix: 'Declare both "price" and "priceCurrency" on the Offer.' });
    }
    if (!hasValue(offer['availability'])) {
      findings.push({ status: 'warn', message: 'The offer does not state availability.', fix: 'Add "availability" (e.g. https://schema.org/InStock) from live inventory.' });
    }
  }

  const recommended = missing(['image', 'brand', 'description']);
  if (recommended.length) {
    findings.push({ status: 'warn', message: `Product is missing ${recommended.join(', ')}.`, fix: `Add ${recommended.join(', ')} to the Product markup.` });
  }
  if (missing(ID_FIELDS).length === ID_FIELDS.length) {
    findings.push({ status: 'warn', message: 'Product has no identifier (sku, mpn or gtin).', fix: 'Add "sku" and, where one exists, "gtin" so answers can match the exact model.' });
  }

  if (!findings.length) findings.push({ status: 'pass', message: 'Product declares name, offers (price, currency, availability), brand, image and an identifier.' });
  return findings;
}

const hasValue = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length);
