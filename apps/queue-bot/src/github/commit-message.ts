/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Squash commit message rules (#10273, carried over from `.mergify.yml`):
 * title and body from the PR, and the only trailers are `Co-authored-by`
 * lines crediting the PR's actual commit authors. Trailers inherited from
 * individual commit messages (agent credits included) are not copied, and
 * any trailer block at the end of the PR body other than `Co-authored-by`
 * is dropped.
 */

import type { GitHubClient } from './client.js';

export interface RepoRef {
  owner: string;
  repo: string;
}

export interface SquashMessageInput {
  number: number;
  title: string;
  body: string | null | undefined;
  /** `Name <email>` strings. Deduplicated case-insensitively by email. */
  coAuthors?: readonly string[];
}

export interface SquashMessage {
  title: string;
  body: string;
}

const TRAILER_LINE = /^([A-Za-z][A-Za-z0-9-]*):\s+\S/;
const CO_AUTHOR = /^co-authored-by$/i;

function emailOf(coAuthor: string): string {
  const match = /<([^>]+)>/.exec(coAuthor);
  return (match ? match[1] : coAuthor).trim().toLowerCase();
}

/** Splits a trailing git trailer block (after the last blank line) off a body. */
function splitTrailers(body: string): { text: string; trailers: string[] } {
  const lines = body.replace(/\r\n/g, '\n').replace(/\s+$/, '').split('\n');
  let start = lines.length;
  while (start > 0 && TRAILER_LINE.test(lines[start - 1])) start--;
  const isBlock = start < lines.length && (start === 0 || lines[start - 1].trim() === '');
  if (!isBlock) return { text: lines.join('\n'), trailers: [] };
  return { text: lines.slice(0, start).join('\n').replace(/\s+$/, ''), trailers: lines.slice(start) };
}

export function buildSquashMessage(input: SquashMessageInput): SquashMessage {
  const title = `${input.title.trim()} (#${input.number})`;
  const { text, trailers } = splitTrailers(input.body ?? '');
  const seen = new Set<string>();
  const coAuthors: string[] = [];
  const addCoAuthor = (value: string) => {
    const email = emailOf(value);
    if (email.length === 0 || seen.has(email)) return;
    seen.add(email);
    coAuthors.push(value.trim());
  };
  for (const line of trailers) {
    const match = TRAILER_LINE.exec(line);
    if (match && CO_AUTHOR.test(match[1])) addCoAuthor(line.slice(line.indexOf(':') + 1));
  }
  for (const author of input.coAuthors ?? []) addCoAuthor(author);
  const trailerBlock = coAuthors.map((author) => `Co-authored-by: ${author}`).join('\n');
  const body = [text, trailerBlock].filter((part) => part.length > 0).join('\n\n');
  return { title, body };
}

interface PullCommit {
  author: { login: string } | null;
  commit: { author: { name: string; email: string } | null };
}

/**
 * Commit authors of a PR other than the PR author, as `Name <email>`.
 * Commits without an author email are skipped. Bots that authored commits
 * (for example a cloud agent pushing a fix) are credited like anyone else.
 */
export async function collectCoAuthors(
  client: GitHubClient,
  repo: RepoRef,
  pr: number,
  prAuthorLogin: string | undefined,
): Promise<string[]> {
  const commits = await client.paginate<PullCommit>(`/repos/${repo.owner}/${repo.repo}/pulls/${pr}/commits`, {}, 3);
  const out: string[] = [];
  for (const c of commits) {
    const author = c.commit.author;
    if (!author || !author.email) continue;
    if (prAuthorLogin && c.author?.login === prAuthorLogin) continue;
    out.push(`${author.name} <${author.email}>`);
  }
  return out;
}
