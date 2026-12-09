export function devtoolsCredentialPath(port: number): string;

export function writeDevtoolsCredential(
  port: number,
  credential: { url: string; token: string; pid: number }
): string;

export function removeDevtoolsCredential(port: number): void;

export function readDevtoolsToken(
  pageUrl: string,
  env?: Record<string, string | undefined>
): string;
