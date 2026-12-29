/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// <reference types="node" />
/**
 * Puts the page together: `index.html` is the shell, `stops/*.html` the ten sheets, `sheet-index.html` the back
 * matter. The result is one complete document, so it reads without JavaScript.
 *
 * In a stop file: `<what>`, `<how>` and `<proof>` are the three depths, `<x-code lang title>` is source text that
 * needs no escaping, and `{{name}}` is a number from facts.ts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { heights, nudges, place, ticks } from '../ui/margin.ts';
import { STOPS } from '../world/journey.ts';
import { UPRIGHT } from '../world/route.ts';
import { creditRows, fromSwisstopo } from './credits.ts';
import { highlight } from './highlight.ts';
import { facts } from './facts.ts';
import { folder } from './world-folders.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const world = join(here, '..', '..', 'public', 'world');

const DEPTHS = [
  { id: 'what', label: 'What' },
  { id: 'how', label: 'How' },
  { id: 'proof', label: 'Proof' },
] as const;

const read = (file: string): string => readFileSync(join(here, file), 'utf8').replace(/^<!--[\s\S]*?-->\n/, '');

function part(source: string, tag: string, file: string): string {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(source);
  if (!match) throw new Error(`${file} has no <${tag}>`);
  return match[1].trim();
}

/**
 * The finished still of a stop, once it has been rendered, and for upright screens their own, from the same width over
 * height on as in the picture: see UPRIGHT. Phones say they need a little less than they do, or the widest take the big one.
 */
function plate(id: string, first: boolean): string {
  const has = (file: string): boolean => existsSync(join(world, id, file));
  if (!has('plate.avif')) return '';
  const at = `/world/${folder(id)}`;
  const set = (name: string, [small, full]: readonly [number, number]): string =>
    `srcset="${has(`${name}-s.avif`) ? `${at}/${name}-s.avif ${small}w, ` : ''}${at}/${name}.avif ${full}w" sizes="(max-width: 500px) 88vw, 100vw"`;
  const upright = has('plate-p.avif') ? `<source media="(max-aspect-ratio: ${UPRIGHT * 100}/100)" ${set('plate-p', [576, 1152])} width="1152" height="1440">` : '';
  const load = first ? 'fetchpriority="high"' : 'loading="lazy"';
  return `<picture>${upright}<img class="plate" src="${at}/plate.avif" ${set('plate', [1280, 2560])} width="2560" height="1440" alt="" ${load} decoding="async"></picture>`;
}

function sheet(index: number): string {
  const { id, ifc } = STOPS[index];
  const file = `stops/${index}-${id}.html`;
  const source = read(file);
  const heading = index === 0 ? 'h1' : 'h2';
  const depths = DEPTHS.map(({ id: depth, label }) => `
      <section class="depth" id="${id}-${depth}" data-depth="${depth}" aria-labelledby="${id}-${depth}-h">
        <h3 id="${id}-${depth}-h">${label}</h3>
        ${part(source, depth, file)}
      </section>`).join('');
  const sourced = fromSwisstopo(id);
  // What a visitor may do at once, without opening a depth.
  const acts = source.includes('<acts>') ? part(source, 'acts', file) : '';
  const buttons = DEPTHS.map(({ id: depth, label }) =>
    `<button type="button" data-depth="${depth}" aria-expanded="false" aria-controls="${id}-${depth}" aria-label="${label}: ${TITLES[index]}">${label}</button>`).join('');
  const say = `<header class="say">
        <p class="cls"><code>${ifc}</code>${sourced ? ' <a href="#credits">© swisstopo</a>' : ''}</p>
        <${heading} id="${id}-h">${part(source, 'title', file)}</${heading}>
      </header>`;
  return `
  <article class="stop" id="${id}" data-stop="${index}"${sourced ? ' data-sourced' : ''} aria-labelledby="${id}-h">
    <div class="hold">
      ${plate(id, index === 0)}
      ${say}
      <div class="note">
        <div class="lead">${part(source, 'lead', file)}</div>
        ${acts}
        <div class="depths" role="group" aria-label="Read more">${buttons}</div>${depths}
      </div>
    </div>
  </article>`;
}

const TITLES = STOPS.map(({ id }, index) => part(read(`stops/${index}-${id}.html`), 'title', id));

/** Height of the picture at rest, rounded for a ruler. The one source of every size on the page is journey.ts. */
function size(index: number): string {
  const metres = heights[index];
  const [scale, name] = metres >= 1000 ? [1e-3, 'km'] : metres >= 1 ? [1, 'm'] : metres >= 0.01 ? [100, 'cm'] : metres >= 0.0001 ? [1000, 'mm'] : [1e6, 'µm'];
  return `${Number((metres * scale).toPrecision(metres * scale >= 0.1 ? 2 : 1))} ${name}`;
}

/** Laid out for a window 900 px high. The page corrects the nudges for others. */
function ruler(): string {
  const shift = nudges(852);
  const labels = STOPS.map(({ id, ifc }, index) =>
    `<li style="--at:${place(heights[index]).toFixed(4)};--nudge:${shift[index].toFixed(1)}px"><a href="#${id}"><span class="size">${size(index)}</span><span class="name">${ifc}</span></a></li>`);
  const marks = ticks().map((at) => `<i class="tick" style="--at:${at.toFixed(4)}"></i>`);
  return `<ol>${labels.join('')}</ol><div class="marks" aria-hidden="true">${marks.join('')}<i class="hand"></i></div>`;
}

/** Small line drawings printed with the index, so opening it never fetches the ten stills. */
const drawings: Record<string, string> = {
  site: 'M1 23 13 8l5 6 6-9 15 18H1Zm7-9 5 1 2-4m3 3 5-2 3 2 3-3M10 23l8-9 9 9',
  city: 'M1 24h38M4 24V13h7v11m0-16h9v16M11 8v16m9-7h7V5h8v19M14 12h3m-3 4h3m-3 4h3M30 9h2m-2 4h2m-2 4h2',
  building: 'M4 21V8l20-5 12 5v13l-12 4zM24 3v22M4 12l20-3 12 3M4 17l20-1 12 1M10 7v15m7-17v18m13-17v17',
  storey: 'M3 4h34v20H3zM3 13h7m4 0h9v-3m0-6v3m0 6h14M14 4v9m5 0v4m0 4v3M3 17h5v7',
  space: 'M3 3h34v22H3zM3 3l10 6h14l10-6M3 25l10-6V9m14 0v10l10 6m-24-6h14M17 19v-7h6v7',
  node: 'M16 3h8v7h13v8H24v7h-8v-7H3v-8h13zM12 10v8m16-8v8M16 7h8m-8 14h8M6 14h3m22 0h3m-13-2v4m-2-2h4',
  bolt: 'M3 9l4-4h5v18H7l-4-4zM3 10h9m-9 8h9m0-8h23l2 2v4l-2 2H12m9-8-3 8m7-8-3 8m7-8-3 8m7-8-3 8',
  mesh: 'M2 20 9 6l15-3 14 13-13 9zM2 20l15-6L9 6m8 8 7-11 1 22-8-11 21 2',
  point: 'M20 2v24M3 14h34M8 23 32 5M26 14a6 6 0 1 1-12 0 6 6 0 1 1 12 0',
  bits: 'M3 4h34v20H3zM3 9h34M11 9v15m9-15v15m9-15v15M5 14h4m4 0h4m5 0h5m4 0h4M5 19h4m4 0h4m5 0h5m4 0h4',
};

const register = (): string => STOPS.map(({ id, ifc }, index) => `<li>
  <span class="n">${String(index + 1).padStart(2, '0')}</span>
  <a class="t" href="#${id}"><svg aria-hidden="true" viewBox="0 0 40 28"><path d="${drawings[id]}"/></svg>${TITLES[index]}</a>
  <code>${ifc}</code><span class="s">${size(index)}</span>
  <span class="d">${DEPTHS.map((d) => `<a href="#${id}-${d.id}" aria-label="${d.label}: ${TITLES[index]}">${d.label}</a>`).join(' ')}</span></li>`).join('\n');

function code(source: string): string {
  return source.replace(/<x-code lang="(\w+)"(?: title="([^"]*)")?>\n?([\s\S]*?)<\/x-code>/g, (_all, lang: string, title: string | undefined, body: string) =>
    `<figure class="code">${title ? `<figcaption>${title}</figcaption>` : ''}<pre tabindex="0"><code>${highlight(body.trimEnd(), lang)}</code></pre></figure>`);
}

function fill(source: string): string {
  const known = facts();
  return source.replace(/\{\{([\w.]+)\}\}/g, (_all, name: string) => {
    const value = known[name];
    if (value === undefined) throw new Error(`No fact called ${name}`);
    return value;
  });
}

function assemble(shell: string): string {
  const stops = STOPS.map((_, index) => sheet(index)).join('\n');
  const back = read('sheet-index.html')
    .replace('<!-- bench-rows -->', () => read('bench-rows.html').replace(/<!--[\s\S]*?-->\n?/g, ''))
    .replace('<!-- register -->', register)
    .replace('<!-- credits -->', creditRows);
  return fill(code(shell.replace('<!-- stops -->', () => stops).replace('<!-- ruler -->', ruler).replace('<!-- sheet-index -->', () => back)));
}

export function pageContent(): Plugin {
  return {
    name: 'page-content',
    transformIndexHtml: {
      order: 'pre',
      handler: (html, { path }) => (path === '/index.html' ? assemble(html) : html),
    },
  };
}

/** Asks for the text face early: the headline is the first thing on the page. */
export function preloadFont(): Plugin {
  return {
    name: 'preload-font',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { path, bundle }) {
        const font = path === '/index.html' && Object.keys(bundle ?? {}).find((file) => /archivo-latin-(?!ext)[\w-]+\.woff2$/.test(file));
        return font ? [{ tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: true, href: `/${font}` }, injectTo: 'head-prepend' }] : [];
      },
    },
  };
}

/**
 * Puts the styles into the page instead of beside it. A browser shows nothing, white or black, until it has them, and
 * on a slow phone a second file is another way there and back. The page's head, its styles and the address of the first
 * still are about 11 kB together, which is what a server may send before it waits for the first answer.
 *
 * The link stays, switched off, and so does the file: before some of the levels Vite's loader makes sure that the
 * page has this stylesheet, and it goes by the address. Without the link it would fetch the styles again on the way
 * down, and without the file those levels would not load at all.
 */
export function stylesInPage(): Plugin {
  return {
    name: 'styles-in-page',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, { path, bundle }) {
        if (path !== '/index.html') return html;
        return takeStylesIn(html, (name) => {
          const file = bundle?.[name];
          return file?.type !== 'asset' ? undefined : typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source);
        });
      },
    },
  };
}

export function takeStylesIn(html: string, read: (name: string) => string | undefined): string {
  const [link, before, name] = /(<link rel="stylesheet"[^>]*) href="\/([^"]+\.css)">/.exec(html) ?? [];
  const styles = name && read(name);
  if (!link || !styles) throw new Error('index.html has no stylesheet to take in');
  if (/<\/style/i.test(styles)) throw new Error(`${name} would end the <style> it is put into`);
  return html.replace(link, () => `<style>${styles.trim()}</style>\n  ${before} disabled href="/${name}">`);
}
