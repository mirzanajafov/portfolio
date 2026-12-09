import { inflateSync } from 'node:zlib';
import { content, siteUrl } from '@portfolio/content';
import { demoSites } from '@portfolio/content/analytics';
import { pausePunctuation, phoneNumber } from '@portfolio/content/testing';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildCvPdf } from './cv-pdf';
import { linkText } from './format';

const slugsOnCv = ['carwash-ledger', 'portalgun', 'fivefamilies', 'matchium', 'poof', 'marauder'];

let pdf: Buffer;
let text = '';
let pageCount = 0;

async function textOf(file: Buffer): Promise<{ text: string; pages: number }> {
  const document = await getDocument({ data: new Uint8Array(file), useSystemFonts: false }).promise;
  const pages: string[] = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const page = await document.getPage(number);
    const { items } = await page.getTextContent();
    pages.push(items.map((item) => ('str' in item ? item.str : '')).join(' '));
  }
  return { text: pages.join(' ').replace(/\s+/g, ' '), pages: document.numPages };
}

function urisOf(file: Buffer): string[] {
  return [...file.toString('latin1').matchAll(/\/URI \(([^)]*)\)/g)].map((match) => match[1] ?? '');
}

function unicodeMaps(file: Buffer): string[] {
  const raw = file.toString('latin1');
  const maps: string[] = [];
  for (const match of raw.matchAll(/(?<!end)stream\r?\n/g)) {
    const start = match.index + match[0].length;
    const body = file.subarray(start, raw.indexOf('endstream', start));
    let decoded = '';
    try {
      decoded = inflateSync(body).toString('latin1');
    } catch {
      decoded = body.toString('latin1');
    }
    if (decoded.includes('beginbfrange') || decoded.includes('beginbfchar')) {
      maps.push(decoded);
    }
  }
  return maps;
}

beforeAll(async () => {
  pdf = await buildCvPdf(content);
  ({ text, pages: pageCount } = await textOf(pdf));
}, 30_000);

describe('the CV as a PDF', () => {
  it('is a real PDF that fits on two pages', () => {
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(text.length).toBeGreaterThan(500);
    expect(pageCount).toBeLessThanOrEqual(2);
  });

  it('extracts as text in reading order, which is what an applicant tracking system sees', () => {
    const order = [
      content.profile.name,
      content.profile.headline,
      'Experience',
      ...content.cv.experience.map((role) => role.company ?? role.role),
      'Projects',
      'Skills',
      'Languages',
    ];
    const upper = text.toUpperCase();
    let cursor = -1;
    for (const marker of order) {
      const found = upper.indexOf(marker.toUpperCase(), cursor + 1);
      expect(found, `"${marker}" should come after what precedes it`).toBeGreaterThan(cursor);
      cursor = found;
    }
  });

  it('keeps every word intact, with no ligatures that drop letters on extraction', () => {
    const source = [...content.cv.experience, ...content.cv.mentoring]
      .flatMap((role) => [role.about ?? '', ...role.highlights])
      .concat(content.cv.languages.map((language) => language.level))
      .join(' ');
    const words = new Set(source.split(/[^A-Za-z]+/).filter((word) => word.length >= 3));
    const lower = text.toLowerCase();
    const missing = [...words].filter((word) => !lower.includes(word.toLowerCase()));
    expect(missing).toEqual([]);
  });

  it('maps every glyph back to a single character, so simpler parsers do not lose the f in workflows', () => {
    const maps = unicodeMaps(pdf);
    expect(maps.length).toBeGreaterThan(0);
    const targets = maps.flatMap((map) =>
      [...map.matchAll(/\[([^\]]*)\]/g)].flatMap((array) =>
        [...(array[1] ?? '').matchAll(/<([0-9a-fA-F\s]*)>/g)].map((hex) =>
          (hex[1] ?? '').replace(/\s/g, ''),
        ),
      ),
    );
    expect(targets.length).toBeGreaterThan(50);
    expect(targets.filter((hex) => hex.length > 4)).toEqual([]);
  });

  it("shows the measured result and links of each project on the CV, and no other project's result", () => {
    const unwrapped = text.replace(/-\s+/g, '-');
    for (const project of content.projects) {
      if (slugsOnCv.includes(project.slug)) {
        const links = [project.links.live, project.links.repo]
          .filter((url) => url !== undefined)
          .map(linkText);
        expect(project.headline.kind).toBe('measured');
        expect(unwrapped).toContain(project.headline.text);
        expect(links.filter((link) => !unwrapped.includes(link))).toEqual([]);
      } else {
        expect(unwrapped).not.toContain(project.headline.text);
      }
    }
  });

  it('links the contacts and each project on the CV once each, and nothing around them', () => {
    const uris = urisOf(pdf);
    const { links } = content.profile;
    const projectLinks = slugsOnCv
      .flatMap((slug) => content.projects.filter((project) => project.slug === slug))
      .flatMap((project) => [
        `${siteUrl}/projects/${project.slug}`,
        project.links.live,
        project.links.repo,
      ])
      .filter((url) => url !== undefined);
    expect(uris).toEqual([
      `mailto:${links.email}`,
      siteUrl,
      links.github,
      links.linkedin,
      ...projectLinks,
    ]);
  });

  it('labels contract and freelance work the same way the site does', () => {
    expect(text).toContain('Contract');
    expect(text).toContain('Freelance');
  });

  it('carries the email, the site, no phone number and no pause punctuation', () => {
    expect(text).toContain(content.profile.links.email);
    expect(text).toContain('najafov.dev');
    expect(text).not.toMatch(phoneNumber);
    expect(text).not.toMatch(pausePunctuation);
  });
});

describe('a CV for one application', () => {
  it('reads exactly like the public one, with the code on every link to the site and to a demo that records visits, and nowhere else', async () => {
    const own = await buildCvPdf(content, { ref: 'memh' });
    const coded = new Set([new URL(siteUrl).origin, ...demoSites(content).keys()]);
    expect((await textOf(own)).text).toBe(text);
    expect(urisOf(own)).toEqual(
      urisOf(pdf).map((uri) =>
        URL.canParse(uri) && coded.has(new URL(uri).origin)
          ? `${new URL(uri).origin}${new URL(uri).pathname}?r=memh`
          : uri,
      ),
    );
    expect(urisOf(own)).toContain('https://najafov.dev/?r=memh');
    expect(urisOf(own)).toContain('https://matchium.najafov.dev/?r=memh');
    expect(urisOf(own)).toContain('https://github.com/mirzanajafov/matchium');
    expect(urisOf(own)).toContain('https://www.linkedin.com/in/mirza-najafov');
  });
});
