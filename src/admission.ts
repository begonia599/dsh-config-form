/**
 * Request admission for the configuration endpoint.
 *
 * The harness treats reading configuration as exactly as privileged as writing
 * it: `settings.describe` and `credentials.describe` are loopback-only on the
 * built-in RPC face, because a `trustedHosts` allowance is a DNS-rebinding
 * defense rather than an authorization boundary
 * (`.agents/notes/implemented/architecture/2026-07-30-config-plane-boundaries.md`).
 *
 * `dsh-host-webserver` applies no TLS, auth, or origin policy of its own, so a
 * route registered on it inherits none of that enforcement and must repeat it.
 * This endpoint discloses every installed plugin's configuration plus which
 * credential slots hold a value, which is strictly more than the built-in face
 * exposes, so it admits a request only when all three hold:
 *
 * 1. the peer address is loopback — the connection did not come off the network;
 * 2. the `Host` header names a loopback literal — a rebound DNS name that
 *    resolves to 127.0.0.1 still fails, which is the attack the peer check alone
 *    does not stop;
 * 3. a state-changing method carries same-origin provenance.
 *
 * @module dsh-config-form/admission
 */

import type { IncomingMessage } from 'node:http'

/** Methods that only read; everything else must prove same-origin provenance. */
const READ_METHODS = new Set(['GET', 'HEAD'])

/** Host names that denote this machine and cannot be redirected by DNS. */
const LOOPBACK_HOSTS = new Set(['localhost', '::1', '[::1]'])

/** Why a request was refused, for the response body and the log line. */
export type RefusalReason = 'peer-not-loopback' | 'host-not-loopback' | 'cross-origin'

/** Outcome of admission: either the request may proceed, or it is refused with a reason. */
export type Admission = { admitted: true } | { admitted: false; reason: RefusalReason }

/**
 * Whether a raw address literal denotes the loopback interface.
 * @param address - a peer address or a `Host` header host component.
 * @returns true for IPv4 loopback, IPv6 loopback, and `localhost`.
 */
function isLoopbackLiteral(address: string): boolean {
  const bare = address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address
  if (LOOPBACK_HOSTS.has(bare.toLowerCase())) return true
  // Node reports IPv4 peers over a dual-stack socket as ::ffff:127.0.0.1.
  const v4 = bare.startsWith('::ffff:') ? bare.slice('::ffff:'.length) : bare
  const octets = v4.split('.')
  if (octets.length !== 4) return false
  if (octets.some(octet => octet.length === 0 || !/^\d{1,3}$/.test(octet) || Number(octet) > 255)) return false
  return octets[0] === '127'
}

/**
 * Split a `Host` header into its host component, dropping the port.
 * @param host - the raw header value.
 * @returns the host component, bracketed IPv6 literal preserved.
 */
function hostComponent(host: string): string {
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1)
  const colon = host.indexOf(':')
  return colon === -1 ? host : host.slice(0, colon)
}

/**
 * Decide whether one request may reach the configuration endpoint.
 * @param req - the incoming request, whose socket supplies the peer address.
 * @returns the admission decision; a refusal names which check failed.
 */
export function admit(req: IncomingMessage): Admission {
  const peer = req.socket.remoteAddress
  if (peer === undefined || !isLoopbackLiteral(peer)) return { admitted: false, reason: 'peer-not-loopback' }

  const host = req.headers.host
  if (host === undefined || !isLoopbackLiteral(hostComponent(host))) {
    return { admitted: false, reason: 'host-not-loopback' }
  }

  if (READ_METHODS.has(req.method ?? 'GET')) return { admitted: true }

  // A browser labels every same-document request; a non-browser caller sends
  // neither header and is refused rather than trusted by omission.
  const site = req.headers['sec-fetch-site']
  if (site === 'same-origin') return { admitted: true }
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin === `http://${host}`) return { admitted: true }
  return { admitted: false, reason: 'cross-origin' }
}
