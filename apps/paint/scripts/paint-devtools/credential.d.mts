export function canonicalWorktreeRoot(directory?: string): string;

/** Recognizes localhost, IPv4 and IPv6 loopback aliases on the same scheme and port. */
export function sameDevtoolsOrigin(recorded: URL, requested: URL): boolean;

export function devtoolsCredentialDirectory(): string;

export function devtoolsCredentialPath(port: number, directory?: string): string;

export function writeDevtoolsCredential(
  port: number,
  credential: { url: string; token: string; pid: number; instance: string; worktreeRoot: string },
  directory?: string
): string;

export function removeDevtoolsCredential(port: number, instance: string, directory?: string): void;

export function readDevtoolsCredential(
  pageUrl: string,
  env?: Record<string, string | undefined>,
  directory?: string
): { token: string; instance: string; url: string };

export function readDevtoolsToken(
  pageUrl: string,
  env?: Record<string, string | undefined>,
  directory?: string
): string;
