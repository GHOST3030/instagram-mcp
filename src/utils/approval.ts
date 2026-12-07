import { z } from 'zod';

/**
 * Shared Zod input fields for write operations that enforce dry-run by default.
 * Both `execute: true` and `approval_confirmed: true` must be explicitly supplied
 * for any state-mutating Instagram action to run.
 */
export const writeApprovalFields = {
  execute: z
    .boolean()
    .default(false)
    .describe(
      'Set to true to execute this write operation against Instagram. Defaults to false (dry-run preview).',
    ),
  approval_confirmed: z
    .boolean()
    .default(false)
    .describe(
      'Explicit human approval confirmation. Must be true alongside execute=true to perform the live write action.',
    ),
};

export interface ApprovalDecision {
  approved: boolean;
  dryRunResponse?: {
    status: 'dry_run';
    action: string;
    message: string;
    required_to_execute: {
      execute: true;
      approval_confirmed: true;
    };
    preview: Record<string, unknown>;
  };
}

export function evaluateWriteApproval(
  action: string,
  params: { execute?: boolean; approval_confirmed?: boolean },
  preview: Record<string, unknown>,
  dryRunDefault = true,
): ApprovalDecision {
  const execute = params.execute ?? !dryRunDefault;
  const confirmed = params.approval_confirmed ?? false;

  if (execute && confirmed) {
    return { approved: true };
  }

  const reason = !execute
    ? 'Dry-run mode is active by default for write operations. Review the preview and re-invoke with execute=true and approval_confirmed=true to execute.'
    : 'Explicit approval is required before executing write operations. Re-invoke with approval_confirmed=true after user confirmation.';

  return {
    approved: false,
    dryRunResponse: {
      status: 'dry_run',
      action,
      message: reason,
      required_to_execute: {
        execute: true,
        approval_confirmed: true,
      },
      preview,
    },
  };
}
