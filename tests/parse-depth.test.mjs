// Deeper metadata parsing: XMP keywords/dates/rating, extra EXIF tags, ICC description, JPEG technical.
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { parseXmpFields } from '../modules/image-parsers/metadata-text.js';

const timed = (fn) => { const t = performance.now(); const out = fn(); return { out, ms: performance.now() - t }; };
const xmpDoc = (body, attrs = '') =>
  `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description rdf:about="" ${attrs}>${body}</rdf:Description></rdf:RDF></x:xmpmeta>`;

test('XMP keywords: every rdf:li of dc:subject Bag and Seq, deduped, plus lr:hierarchicalSubject', () => {
  const out = parseXmpFields(xmpDoc(
    '<dc:subject><rdf:Bag><rdf:li>beach</rdf:li><rdf:li>sunset</rdf:li><rdf:li>pier</rdf:li></rdf:Bag></dc:subject>'
    + '<dc:subject><rdf:Seq><rdf:li>sunset</rdf:li><rdf:li xml:lang="en">sea</rdf:li></rdf:Seq></dc:subject>'
    + '<lr:hierarchicalSubject><rdf:Bag><rdf:li>Places|Pier</rdf:li><rdf:li>Time|Evening</rdf:li></rdf:Bag></lr:hierarchicalSubject>'
    + '<dc:title><rdf:Alt><rdf:li>Not a keyword</rdf:li></rdf:Alt></dc:title>'));
  assert.equal(out.keywords, 'beach, sunset, pier, sea');
  assert.equal(out.hierarchicalSubject, 'Places|Pier, Time|Evening');
  assert.equal(out.title, 'Not a keyword');
});

test('XMP keywords: an empty subject does not swallow the title list, broken subjects stay bounded', () => {
  const out = parseXmpFields(xmpDoc('<dc:subject><rdf:Bag/></dc:subject><dc:title><rdf:Alt><rdf:li>T</rdf:li></rdf:Alt></dc:title>'));
  assert.equal(out.keywords, '');
  assert.equal(out.hierarchicalSubject, undefined);
  // Unclosed subject: items up to the next opener belong to it.
  const broken = parseXmpFields('<dc:subject><rdf:li>a</rdf:li><dc:subject><rdf:li>b</rdf:li>');
  assert.equal(broken.keywords, 'a, b');
});

test('XMP keywords stay linear on crafted openers', () => {
  for (const unit of ['<dc:subject>', '<dc:subject><rdf:li>', '<dc:subject><rdf:li>x', '<lr:hierarchicalSubject><rdf:li>']) {
    const xml = unit.repeat(Math.ceil((512 * 1024) / unit.length));
    const { ms } = timed(() => parseXmpFields(xml));
    assert.ok(ms < 300, `${unit} x 512 KiB took ${ms} ms`);
  }
  const many = '<dc:subject><rdf:Bag>' + Array.from({ length: 50000 }, (_, i) => `<rdf:li>k${i}</rdf:li>`).join('') + '</rdf:Bag></dc:subject>';
  const { out, ms } = timed(() => parseXmpFields(many));
  assert.ok(ms < 300, `50k keywords in one bag took ${ms} ms`);
  assert.ok(out.keywords.startsWith('k0, k1, ') && out.keywords.endsWith('k49999'));
});
