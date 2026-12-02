/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Squash commit message rules (#10273, carried over from `.mergify.yml`,
 * which uses `trailers: [co-authored-by]`): title and body from the PR, and
 * the only trailers are `Co-authored-by` lines crediting the PR's actual
 * commit authors (the caller's `coAuthors`, from `collectCoAuthors`).
 *
 * Nothing in the PR body is credited: any `Co-authored-by:` line in it,
 * anywhere, is removed (PR descriptions omit agent credits, #10273), and a
 * trailer block at the end of the body is dropped. Trailers inherited from
 * individual commit messages are not copied either.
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
  /**
   * The PR's commit authors other than the PR author, as `Name <email>`.
   * Deduplicated case-insensitively by email. The only source of credit.
   */
  coAuthors?: readonly string[];
}

export interface SquashMessage {
  title: string;
  body: string;
}

const TRAILER_LINE = /^([A-Za-z][A-Za-z0-9-]*):\s+\S/;
const CO_AUTHOR_LINE = /^\s*co-authored-by:/i;

function emailOf(coAuthor: string): string {
  const match = /<([^>]+)>/.exec(coAuthor);
  return (match ? match[1] : coAuthor).trim().toLowerCase();
}

/**
 * The PR body as commit text: every `Co-authored-by:` line removed, then a
 * trailing git trailer block (after the last blank line) dropped.
 */
function bodyText(body: string): string {
  const lines = body
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => !CO_AUTHOR_LINE.test(line))
    .join('\n')
    .replace(/\s+$/, '')
    .split('\n');
  let start = lines.length;
  while (start > 0 && TRAILER_LINE.test(lines[start - 1])) start--;
  const isBlock = start < lines.length && (start === 0 || lines[start - 1].trim() === '');
  return (isBlock ? lines.slice(0, start) : lines).join('\n').replace(/\s+$/, '');
}

export function buildSquashMessage(input: SquashMessageInput): SquashMessage {
  const title = `${input.title.trim()} (#${input.number})`;
  const text = bodyText(input.body ?? '');
  const seen = new Set<string>();
  const coAuthors: string[] = [];
  for (const author of input.coAuthors ?? []) {
    const email = emailOf(author);
    if (email.length === 0 || seen.has(email)) continue;
    seen.add(email);
    coAuthors.push(author.trim());
  }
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
