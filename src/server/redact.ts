// Prompts routinely contain credentials pasted mid-session. Costellia renders prompts on
// screen and into screenshots, so secrets are masked before they ever leave the scanner.
// Shape is preserved (prefix + length hint) so a prompt still reads sensibly.
const PATTERNS: Array<[RegExp, string]> = [
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, 'github_pat'],
  [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, 'github_token'],
  [/\bsk-ant-[A-Za-z0-9\-_]{16,}/g, 'anthropic_key'],
  [/\bsk-proj-[A-Za-z0-9\-_]{16,}/g, 'openai_key'],
  [/\bsk-[A-Za-z0-9]{32,}/g, 'api_key'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, 'slack_token'],
  [/\bAKIA[0-9A-Z]{16}\b/g, 'aws_key_id'],
  [/\bAIza[0-9A-Za-z\-_]{30,}/g, 'google_key'],
  [/\bglpat-[A-Za-z0-9\-_]{16,}/g, 'gitlab_token'],
  [/\bnpm_[A-Za-z0-9]{30,}/g, 'npm_token'],
  [/\bey[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, 'jwt'],
  [/\b[Bb]earer\s+[A-Za-z0-9\-._~+/]{20,}=*/g, 'bearer_token'],
  [/(\b(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd)\b\s*[:=]\s*["']?)([A-Za-z0-9\-._~+/]{12,})/gi, 'assigned_secret'],
];

export function redactSecrets(text: string): string;
export function redactSecrets(text: string | null | undefined): string | null | undefined;
export function redactSecrets(text: string | null | undefined): string | null | undefined {
  if (!text) return text;
  let out = text;
  for (const [re, label] of PATTERNS) {
    out = out.replace(re, (_match: string, prefix?: string) =>
      label === 'assigned_secret' ? `${prefix}‹${label} redacted›` : `‹${label} redacted›`
    );
  }
  return out;
}
