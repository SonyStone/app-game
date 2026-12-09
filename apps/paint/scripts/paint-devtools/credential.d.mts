export function devtoolsCredentialDirectory(): string;

export function devtoolsCredentialPath(port: number, directory?: string): string;

export function writeDevtoolsCredential(
  port: number,
  credential: { url: string; token: string; pid: number },
  directory?: string
): string;

export function removeDevtoolsCredential(port: number, directory?: string): void;

export function readDevtoolsToken(
  pageUrl: string,
  env?: Record<string, string | undefined>,
  directory?: string
): string;
