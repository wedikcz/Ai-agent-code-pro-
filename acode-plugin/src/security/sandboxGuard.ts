const PROTECTED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '.env',
  '.env.local',
  '.env.production',
  'id_rsa',
  'id_ed25519',
]);

const DANGEROUS_COMMAND_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\s+--force)\b/i, reason: 'Recursive forced deletion (rm -rf)' },
  { pattern: /\brm\s+.*(\/|\*|\.\.)/i, reason: 'Broad or parent-directory file removal' },
  { pattern: /\bmkfs(\.[a-z0-9]+)?\b/i, reason: 'Filesystem formatting command (mkfs)' },
  { pattern: /\bdd\s+if=/i, reason: 'Raw disk write command (dd)' },
  { pattern: /\b(curl|wget)\b[^|]*\|\s*(sh|bash|zsh|ash)\b/i, reason: 'Piped remote script execution' },
  { pattern: /\bchmod\s+(-R\s+)?777\b/i, reason: 'Insecure world-writable permissions (chmod 777)' },
  { pattern: /\bgit\s+push\s+.*(--force|-f)\b/i, reason: 'Force git push' },
  { pattern: /\bgit\s+reset\s+--hard\b/i, reason: 'Hard git reset discarding changes' },
  { pattern: />\s*\/dev\/sd[a-z]/i, reason: 'Direct block device overwrite' },
  { pattern: /\b(shutdown|reboot|halt|poweroff)\b/i, reason: 'System power state modification' },
  { pattern: /:\(\)\s*\{\s*:\|:&\s*\};:/, reason: 'Fork bomb pattern detected' },
  { pattern: /\bsudo\b/i, reason: 'Privilege escalation (sudo)' },
];

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[a-zA-Z0-9_-]{16,}\b/g,
  /\bsk-ant-[a-zA-Z0-9_-]{16,}\b/g,
  /\bsk-or-v1-[a-zA-Z0-9_-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{25,}\b/g,
  /\bghp_[0-9A-Za-z]{20,}\b/g,
  /\bgithub_pat_[0-9A-Za-z_]{20,}\b/g,
  /\bxai-[0-9A-Za-z_-]{16,}\b/g,
  /\bpplx-[0-9A-Za-z_-]{16,}\b/g,
  /\bgsk_[0-9A-Za-z_-]{16,}\b/g,
  /\btvly-[0-9A-Za-z_-]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
];

export interface PathValidationResult {
  ok: boolean;
  normalizedPath: string;
  reason?: string;
}

export function normalizePosixPath(inputPath: string): string {
  const replaced = inputPath.replace(/\\/g, '/').trim();
  const isAbsolute = replaced.startsWith('/');
  const parts = replaced.split('/');
  const stack: string[] = [];

  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbsolute) {
        stack.push('..');
      }
      continue;
    }
    stack.push(part);
  }

  return (isAbsolute ? '/' : '') + stack.join('/');
}

export function validateProjectPath(
  projectRoot: string,
  targetPath: string,
  options: { allowHiddenPaths?: boolean; allowWriteProtected?: boolean } = {}
): PathValidationResult {
  if (!targetPath || typeof targetPath !== 'string') {
    return { ok: false, normalizedPath: '', reason: 'Path must be a non-empty string.' };
  }

  if (targetPath.includes('\0')) {
    return { ok: false, normalizedPath: '', reason: 'Null byte detected in path.' };
  }

  const rootNorm = normalizePosixPath(projectRoot || '/project').replace(/\/+$/, '') || '/';
  const rawTrimmed = targetPath.replace(/\\/g, '/').trim();

  // Reject Windows drive letters or URI schemes outside project
  if (/^[a-zA-Z]:/.test(rawTrimmed) || /^[a-zA-Z]+:\/\//.test(rawTrimmed)) {
    return { ok: false, normalizedPath: '', reason: 'External protocol or drive paths are blocked.' };
  }

  let relativePath: string;
  if (rawTrimmed.startsWith('/')) {
    const absNorm = normalizePosixPath(rawTrimmed);
    if (absNorm !== rootNorm && !absNorm.startsWith(rootNorm + '/')) {
      return {
        ok: false,
        normalizedPath: '',
        reason: `Access denied: path "${targetPath}" escapes project root "${rootNorm}".`,
      };
    }
    relativePath = absNorm === rootNorm ? '.' : absNorm.slice(rootNorm.length + 1);
  } else {
    const joined = normalizePosixPath((rootNorm === '/' ? '' : rootNorm) + '/' + rawTrimmed);
    if (joined !== rootNorm && !joined.startsWith(rootNorm + '/')) {
      return {
        ok: false,
        normalizedPath: '',
        reason: `Path traversal blocked: "${targetPath}" escapes project root.`,
      };
    }
    relativePath = joined === rootNorm ? '.' : joined.slice(rootNorm.length + 1);
  }

  if (!relativePath || relativePath === '.') {
    return { ok: true, normalizedPath: '.' };
  }

  const segments = relativePath.split('/');
  if (segments.includes('..')) {
    return { ok: false, normalizedPath: '', reason: 'Parent traversal segments are prohibited.' };
  }

  if (!options.allowHiddenPaths) {
    for (const seg of segments) {
      if (PROTECTED_SEGMENTS.has(seg)) {
        return {
          ok: false,
          normalizedPath: relativePath,
          reason: `Protected path "${seg}" is isolated by security policy.`,
        };
      }
      if (seg.endsWith('.pem') || seg.endsWith('.key')) {
        return {
          ok: false,
          normalizedPath: relativePath,
          reason: `Private key file "${seg}" cannot be accessed by agent.`,
        };
      }
    }
  }

  return { ok: true, normalizedPath: relativePath };
}

export interface CommandSafetyReport {
  safeForAuto: boolean;
  isDangerous: boolean;
  reasons: string[];
}

export function inspectTerminalCommand(command: string): CommandSafetyReport {
  const trimmed = command.trim();
  if (!trimmed) {
    return { safeForAuto: false, isDangerous: true, reasons: ['Empty command'] };
  }

  const reasons: string[] = [];
  for (const rule of DANGEROUS_COMMAND_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      reasons.push(rule.reason);
    }
  }

  // Also check parent directory traversal in shell commands
  if (/(^|\s)\.\.(\/|\s|$)/.test(trimmed)) {
    reasons.push('Command references parent directory (..) outside project root');
  }

  const isDangerous = reasons.length > 0;
  return {
    safeForAuto: !isDangerous,
    isDangerous,
    reasons,
  };
}

export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  if (!input) return input;
  let output = input;

  for (const secret of extraSecrets) {
    if (secret && secret.trim().length >= 8) {
      output = output.split(secret).join('[REDACTED_SECRET]');
    }
  }

  for (const regex of SECRET_PATTERNS) {
    output = output.replace(regex, (match) => {
      if (match.toLowerCase().startsWith('bearer ')) {
        return 'Bearer [REDACTED_TOKEN]';
      }
      return `${match.slice(0, 4)}...[REDACTED]`;
    });
  }

  return output;
}

export function validateExternalUrl(urlStr: string): { ok: boolean; reason?: string } {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, reason: 'Only HTTP and HTTPS protocols are permitted.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'Invalid URL format.' };
  }
}
