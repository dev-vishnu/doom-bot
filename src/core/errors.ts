export class DoomBotError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'DoomBotError';
    this.code = code;
    this.details = details;
  }
}

export class PolicyDeniedError extends DoomBotError {
  constructor(tool: string, reason: string, details?: Record<string, unknown>) {
    super('POLICY_DENIED', `Tool "${tool}" denied: ${reason}`, { tool, reason, ...details });
    this.name = 'PolicyDeniedError';
  }
}

export class PathEscapeError extends DoomBotError {
  constructor(targetPath: string, rootDir: string) {
    super('PATH_ESCAPE', `Path "${targetPath}" escapes workspace root "${rootDir}"`, {
      targetPath,
      rootDir,
    });
    this.name = 'PathEscapeError';
  }
}

export class PluginError extends DoomBotError {
  constructor(pluginName: string, message: string, details?: Record<string, unknown>) {
    super('PLUGIN_ERROR', `Plugin "${pluginName}": ${message}`, { pluginName, ...details });
    this.name = 'PluginError';
  }
}

export class ConfigError extends DoomBotError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('CONFIG_ERROR', message, details);
    this.name = 'ConfigError';
  }
}
