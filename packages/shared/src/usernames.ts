import { z } from 'zod';

/**
 * Username exposure for the user's own handles (PLAN §2.3, ADR 0034).
 *
 * Site checks adapted from the Sherlock Project's site data
 * (https://github.com/sherlock-project/sherlock, resources/data.json), used under the MIT License:
 *
 *   MIT License — Copyright (c) 2019 Sherlock Project
 *   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
 *   associated documentation files (the "Software"), to deal in the Software without restriction,
 *   including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense,
 *   and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so,
 *   subject to the following conditions: The above copyright notice and this permission notice shall be
 *   included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS",
 *   WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.
 *
 * Changes: a subset of sites that answered reliably to a server on 2026-12-01 (an existing and a missing
 * handle each); URLs made canonical because Hirz doesn't follow redirects; "redirect means found" added
 * for sites that redirect only existing profiles.
 */

export interface UsernameSite {
  key: string;
  name: string;
  /** Request URL; `{}` is the handle. */
  probe: string;
  /** Profile page shown to the user (defaults to `probe`). */
  profile?: string;
  /**
   * status: 200 found, 400/404/410 not found. redirect: a 3xx means found, 404 not found.
   * message: `notFound` in a 200/404 body means not found, otherwise found (on 200).
   * exact: the trimmed body equal to `notFound` means not found.
   */
  check: 'status' | 'redirect' | 'message' | 'exact';
  notFound?: string;
  /** Handles the site accepts; others are skipped, not probed. */
  regex?: RegExp;
}

export const USERNAME_SITES: readonly UsernameSite[] = [
  { key: 'aboutme', name: 'About.me', probe: 'https://about.me/{}', check: 'status' },
  {
    key: 'bluesky',
    name: 'Bluesky',
    probe: 'https://bsky.app/profile/{}.bsky.social',
    check: 'status',
    regex: /^[a-zA-Z0-9-]{3,18}$/,
  },
  {
    key: 'chess',
    name: 'Chess.com',
    probe: 'https://www.chess.com/callback/user/valid?username={}',
    profile: 'https://www.chess.com/member/{}',
    check: 'message',
    notFound: 'Username is valid',
    regex: /^[a-zA-Z0-9_]{3,25}$/,
  },
  { key: 'codeforces', name: 'Codeforces', probe: 'https://codeforces.com/profile/{}', check: 'status' },
  {
    key: 'freelancer',
    name: 'Freelancer',
    probe: 'https://www.freelancer.com/api/users/0.1/users?usernames%5B%5D={}&compact=true',
    profile: 'https://www.freelancer.com/u/{}',
    check: 'message',
    notFound: '"users":{}',
  },
  {
    key: 'github',
    name: 'GitHub',
    probe: 'https://github.com/{}',
    check: 'status',
    regex: /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/,
  },
  {
    key: 'gitlab',
    name: 'GitLab',
    probe: 'https://gitlab.com/api/v4/users?username={}',
    profile: 'https://gitlab.com/{}',
    check: 'exact',
    notFound: '[]',
  },
  { key: 'goodreads', name: 'Goodreads', probe: 'https://www.goodreads.com/{}', check: 'redirect' },
  {
    key: 'hackernews',
    name: 'Hacker News',
    probe: 'https://news.ycombinator.com/user?id={}',
    check: 'message',
    notFound: 'No such user.',
  },
  {
    key: 'hackerone',
    name: 'HackerOne',
    probe: 'https://hackerone.com/{}',
    check: 'message',
    notFound: 'Page not found',
  },
  { key: 'imgur', name: 'Imgur', probe: 'https://imgur.com/user/{}', check: 'status' },
  { key: 'lastfm', name: 'Last.fm', probe: 'https://www.last.fm/user/{}', check: 'status' },
  {
    key: 'linktree',
    name: 'Linktree',
    probe: 'https://linktr.ee/{}',
    check: 'message',
    notFound: '"statusCode":404',
    regex: /^[\w.]{2,30}$/,
  },
  { key: 'patreon', name: 'Patreon', probe: 'https://www.patreon.com/{}', check: 'redirect' },
  { key: 'pinterest', name: 'Pinterest', probe: 'https://www.pinterest.com/{}/', check: 'status' },
  { key: 'scribd', name: 'Scribd', probe: 'https://www.scribd.com/{}', check: 'redirect' },
  { key: 'soundcloud', name: 'SoundCloud', probe: 'https://soundcloud.com/{}', check: 'status' },
  { key: 'sourceforge', name: 'SourceForge', probe: 'https://sourceforge.net/u/{}', check: 'redirect' },
  {
    key: 'strava',
    name: 'Strava',
    probe: 'https://www.strava.com/athletes/{}',
    check: 'status',
    regex: /^[^.]*$/,
  },
  { key: 'vimeo', name: 'Vimeo', probe: 'https://vimeo.com/{}', check: 'status' },
  {
    key: 'wikipedia',
    name: 'Wikipedia',
    probe: 'https://en.wikipedia.org/wiki/Special:CentralAuth/{}?uselang=qqx',
    profile: 'https://en.wikipedia.org/wiki/User:{}',
    check: 'message',
    notFound: 'centralauth-admin-nonexistent:',
  },
  {
    key: 'xboxgamertag',
    name: 'Xbox gamertag (xboxgamertag.com)',
    probe: 'https://xboxgamertag.com/search/{}',
    check: 'status',
  },
  { key: 'youtube', name: 'YouTube', probe: 'https://www.youtube.com/@{}', check: 'status' },
];

/** Every host the username check may contact (the provider's allowlist). */
export const USERNAME_SITE_HOSTS: readonly string[] = [
  ...new Set(USERNAME_SITES.map((s) => new URL(s.probe.replace('{}', 'x')).hostname)),
];

/** A handle Hirz will look up at all. */
export const HANDLE_RE = /^[A-Za-z0-9._-]{1,39}$/;
export const siteUrl = (template: string, handle: string) =>
  template.replace('{}', encodeURIComponent(handle));
/** Once a day per handle at most (ADR 0034). */
export const HANDLE_CHECK_EVERY_MS = 24 * 3600_000;

export const HANDLE_HIT_STATUSES = ['found', 'dismissed', 'added'] as const;
export type HandleHitStatus = (typeof HANDLE_HIT_STATUSES)[number];

export const handleReportSchema = z.object({
  identityId: z.string(),
  checkedAt: z.number().nullable(),
  /** Queued or running now. */
  pending: z.boolean(),
  /** Sites that couldn't be checked at the last run (blocked, timed out). */
  unknown: z.number(),
  hits: z.array(
    z.object({
      site: z.string(),
      status: z.enum(HANDLE_HIT_STATUSES),
      /** An account on the site's domain is already in the inventory. */
      inInventory: z.boolean(),
      firstSeen: z.number(),
    }),
  ),
  enabled: z.boolean(),
});
export type HandleReport = z.infer<typeof handleReportSchema>;
export const handleHitUpdateSchema = z.object({ status: z.enum(['dismissed', 'added', 'found']) }).strict();
