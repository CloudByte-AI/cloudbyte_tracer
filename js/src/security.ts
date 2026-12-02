import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { log } from './transport.js';

export const SECURITY_ATTRIBUTE = 'cloudbyte.security.v1' as const;
const packages = [
  'openai',
  '@anthropic-ai/sdk',
  '@langchain/core',
  '@langchain/langgraph',
  '@google/genai',
  'ai',
];
const token = /^[a-z0-9][a-z0-9_.:/-]{0,95}$/i;
const version = /^[0-9][a-z0-9.!+_-]{0,48}$/i;
export type Destination = { url?: string; provider?: string; region?: string };

export function dnsHost(value?: string): string | undefined {
  if (typeof value !== 'string' || value.length > 254) return undefined;
  const host = value.toLowerCase().replace(/\.$/u, '');
  if (!/\.[a-z][a-z0-9-]*$/u.test(host)) return undefined;
  return host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
    ? host
    : undefined;
}

/**
 * The allowlist as exact hostnames. A string is one host. Entries that are not plain hostnames (a scheme, port,
 * wildcard or IP) are counted in `ignored`; a value that is not a list approves nothing. Never throws.
 */
export function approvedHosts(value: unknown): {
  hosts: Set<string>;
  ignored: number;
  list: boolean;
} {
  const hosts = new Set<string>();
  let entries: unknown[];
  try {
    if (typeof value === 'string') entries = [value];
    else if (
      value !== null &&
      typeof value === 'object' &&
      typeof (value as Iterable<unknown>)[Symbol.iterator] === 'function'
    )
      entries = [...(value as Iterable<unknown>)];
    else return { hosts, ignored: 0, list: false };
  } catch {
    return { hosts, ignored: 0, list: false };
  }
  let ignored = 0;
  for (const entry of entries) {
    const host = typeof entry === 'string' ? dnsHost(entry) : undefined;
    if (host) hosts.add(host);
    else ignored++;
  }
  return { hosts, ignored, list: true };
}

function destinationHost(url?: string) {
  if (typeof url !== 'string' || url.length > 8192) return undefined;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(url)?.[1];
  if (!authority || !/^[!-~]+$/u.test(authority) || authority.includes('\\')) return undefined;
  const address = /^([a-z0-9.-]+)(?::([0-9]{1,5}))?$/i.exec(
    authority.slice(authority.lastIndexOf('@') + 1),
  );
  return address && (!address[2] || Number(address[2]) <= 65535) ? dnsHost(address[1]) : undefined;
}

export function destinationPayload(destination: Destination, state: 'attempted' | 'dispatched') {
  const host = destinationHost(destination.url);
  const provider =
    destination.provider && /^[a-z][a-z0-9_-]{0,31}$/u.test(destination.provider)
      ? destination.provider
      : undefined;
  const region =
    destination.region && /^[a-z][a-z0-9]{1,14}(?:-[a-z0-9]{1,12}){0,3}$/u.test(destination.region)
      ? destination.region
      : undefined;
  return { host, provider, region, state };
}

export function securityToolAttributes({
  destination,
  dispatched = true,
  denied = false,
}: {
  destination?: Destination;
  dispatched?: boolean;
  denied?: boolean;
} = {}) {
  return {
    [SECURITY_ATTRIBUTE]: JSON.stringify({
      ...(destination
        ? { destination: destinationPayload(destination, dispatched ? 'dispatched' : 'attempted') }
        : {}),
      ...(denied ? { denied: true } : {}),
    }),
  };
}

function localFrameworkVersions() {
  const requireApp = createRequire(join(process.cwd(), 'package.json'));
  return packages.flatMap((name) => {
    try {
      let dir = dirname(requireApp.resolve(name));
      for (let depth = 0; depth < 12; depth++) {
        try {
          const candidate = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
          if (
            candidate.name === name &&
            typeof candidate.version === 'string' &&
            version.test(candidate.version)
          )
            return [{ ecosystem: 'npm', name, version: candidate.version as string }];
        } catch {
          /* Package entry points can be nested. */
        }
        const parent = dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    } catch {
      /* Optional framework is absent or has no public entry point. */
    }
    return [];
  });
}

let warnedSecret = false;

export function securityRunAttributes({
  secret,
  endUserId,
  sessionId,
  systemPrompt,
  model,
  tools,
  frameworks,
}: {
  secret?: string;
  endUserId?: string;
  sessionId?: string;
  systemPrompt?: string;
  model?: string;
  tools?: readonly string[];
  frameworks?: boolean;
} = {}) {
  // A missing or short secret leaves the fingerprints out (with one warning per process); it never throws.
  const digest = (kind: string, value?: string) => {
    if (typeof value !== 'string' || Buffer.byteLength(value) > 262_144) return undefined;
    if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) {
      if (!warnedSecret)
        log(
          'agent security fingerprints need a secret of at least 32 bytes; end-user, session and system-prompt fingerprints were left out',
        );
      warnedSecret = true;
      return undefined;
    }
    return createHmac('sha256', secret)
      .update(`cloudbyte-security:v1:${kind}\0${value}`)
      .digest('hex');
  };
  const declared =
    tools &&
    tools.length <= 64 &&
    tools.every((tool) => typeof tool === 'string' && token.test(tool));
  return {
    [SECURITY_ATTRIBUTE]: JSON.stringify({
      end_user: digest('end_user', endUserId),
      session: digest('session', sessionId),
      config: {
        model: model && token.test(model) ? model : undefined,
        tools: declared ? [...new Set(tools)].sort() : undefined,
        system_prompt: digest('system_prompt', systemPrompt),
      },
      ...(frameworks ? { frameworks: localFrameworkVersions() } : {}),
    }),
  };
}
