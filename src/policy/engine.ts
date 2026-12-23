import { PolicyDeniedError } from '../core/errors.js';
import type { EventBus } from '../core/event-bus.js';
import type {
  ApprovalHandler,
  DoomBotTool,
  PolicyConfig,
  PolicyDecision,
  RiskTier,
} from '../core/types.js';

const RISK_ORDER: Record<RiskTier, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

function matchesPattern(pattern: string, toolName: string): boolean {
  if (pattern === '*' || pattern === toolName) return true;
  if (pattern.endsWith('*')) {
    return toolName.startsWith(pattern.slice(0, -1));
  }
  if (pattern.startsWith('*')) {
    return toolName.endsWith(pattern.slice(1));
  }
  return false;
}

/**
 * Least-privilege Policy Engine enforced before every tool call.
 * Evaluation order:
 *   1. Explicit deniedTools list
 *   2. Specific policy rules (first match wins, supports prefix/suffix `*` globs)
 *   3. `exec` scope guard (`allowShellExec`)
 *   4. Scope allowlist (`allowedScopes`)
 *   5. Risk tier ceiling (`maxRiskWithoutApproval`)
 *   6. Default action
 */
export class PolicyEngine {
  private readonly config: PolicyConfig;
  private readonly eventBus?: EventBus;
  private approvalHandler?: ApprovalHandler;

  constructor(config: PolicyConfig, eventBus?: EventBus, approvalHandler?: ApprovalHandler) {
    this.config = config;
    this.eventBus = eventBus;
    this.approvalHandler = approvalHandler;
  }

  setApprovalHandler(handler: ApprovalHandler | undefined): void {
    this.approvalHandler = handler;
  }

  evaluate(tool: Pick<DoomBotTool<any, any>, 'name' | 'scope' | 'risk'>): PolicyDecision {
    for (const denied of this.config.deniedTools) {
      if (matchesPattern(denied, tool.name)) {
        return {
          tool: tool.name,
          scope: tool.scope,
          risk: tool.risk,
          action: 'deny',
          reason: `Tool matches deniedTools pattern "${denied}"`,
          ruleMatched: `denied:${denied}`,
        };
      }
    }

    for (const rule of this.config.rules) {
      if (matchesPattern(rule.tool, tool.name)) {
        return {
          tool: tool.name,
          scope: tool.scope,
          risk: tool.risk,
          action: rule.action,
          reason: rule.reason ?? `Matched policy rule for "${rule.tool}"`,
          ruleMatched: rule.tool,
        };
      }
    }

    if (tool.scope === 'exec' && !this.config.allowShellExec) {
      return {
        tool: tool.name,
        scope: tool.scope,
        risk: tool.risk,
        action: 'deny',
        reason: 'Shell execution is disabled by default (set policy.allowShellExec=true to enable)',
        ruleMatched: 'allowShellExec:false',
      };
    }

    if (!this.config.allowedScopes.includes(tool.scope)) {
      return {
        tool: tool.name,
        scope: tool.scope,
        risk: tool.risk,
        action: 'deny',
        reason: `Capability scope "${tool.scope}" is not in allowedScopes`,
        ruleMatched: `scope:${tool.scope}`,
      };
    }

    if (RISK_ORDER[tool.risk] > RISK_ORDER[this.config.maxRiskWithoutApproval]) {
      return {
        tool: tool.name,
        scope: tool.scope,
        risk: tool.risk,
        action: 'ask',
        reason: `Tool risk "${tool.risk}" exceeds maxRiskWithoutApproval ("${this.config.maxRiskWithoutApproval}")`,
        ruleMatched: `risk:${tool.risk}`,
      };
    }

    return {
      tool: tool.name,
      scope: tool.scope,
      risk: tool.risk,
      action: this.config.defaultAction,
      reason: 'Allowed by default policy',
    };
  }

  async enforce(
    tool: Pick<DoomBotTool<any, any>, 'name' | 'scope' | 'risk'>,
    sessionId: string,
    input: unknown,
  ): Promise<PolicyDecision> {
    const decision = this.evaluate(tool);
    this.eventBus?.emit('policy.decision', { sessionId, ...decision });

    if (decision.action === 'allow') {
      return decision;
    }

    if (decision.action === 'deny') {
      throw new PolicyDeniedError(tool.name, decision.reason, { ruleMatched: decision.ruleMatched });
    }

    // decision.action === 'ask'
    if (!this.approvalHandler) {
      throw new PolicyDeniedError(
        tool.name,
        `${decision.reason} (no approval handler registered)`,
        { ruleMatched: decision.ruleMatched },
      );
    }

    const approved = await this.approvalHandler({
      sessionId,
      tool: tool.name,
      scope: tool.scope,
      risk: tool.risk,
      input,
      reason: decision.reason,
    });

    if (!approved) {
      throw new PolicyDeniedError(tool.name, 'User/host approval denied', {
        ruleMatched: decision.ruleMatched,
      });
    }

    return decision;
  }
}
