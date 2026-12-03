import { useEffect, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import type { OperatingException, OperatingExceptionDecision } from '@/api/generated/platformGateway.gen';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { notifySuccess } from '@/lib/toast';
import { decideOperatingException, scheduleErrorMessage, scheduleKeys } from '../query';
import { createClientUuidV7, EXCEPTION_DECISION_LABELS } from '../schedule-model';

/** Who may do what to one exception: managers approve, reject or withdraw; a requester withdraws their own pending request. */
export function exceptionDecisionRights(
  item: OperatingException,
  viewer: { readonly canManageSchedule: boolean; readonly currentPrincipalId: string },
): { readonly canApproveOrReject: boolean; readonly canCancel: boolean } {
  const isRequester = item.requestedBy === viewer.currentPrincipalId;
  return {
    canApproveOrReject: item.status === 'PENDING_APPROVAL' && viewer.canManageSchedule,
    canCancel:
      (item.status === 'PENDING_APPROVAL' && (viewer.canManageSchedule || isRequester)) ||
      (item.status === 'APPROVED' && viewer.canManageSchedule),
  };
}

export interface ExceptionDecisionRequest {
  readonly item: OperatingException;
  readonly decision: OperatingExceptionDecision;
}

const decisionFormSchema = z.object({
  decisionNote: z.string().trim().max(500, '处理备注不能超过 500 字'),
});

type DecisionFormValues = z.infer<typeof decisionFormSchema>;

const TITLES: Readonly<Record<OperatingExceptionDecision, string>> = {
  APPROVE: '确认审批通过该运行例外申请吗？',
  REJECT: '确认驳回该运行例外申请吗？',
  CANCEL: '确认撤回该运行例外吗？',
};

const CONSEQUENCES: Readonly<Record<OperatingExceptionDecision, string>> = {
  APPROVE: '审批通过后，这几天按申请的安排执行，不再按每周规则。',
  REJECT: '驳回后这几天仍按每周规则执行，申请人可以查看处理备注。',
  CANCEL: '撤回后这几天恢复按每周规则执行。',
};

/** The one confirm step for approving, rejecting or withdrawing an exception, wherever the action starts. */
export function ExceptionDecisionDialog({
  siteId,
  csrfToken,
  request,
  onClose,
}: {
  readonly siteId: string;
  readonly csrfToken: string;
  readonly request: ExceptionDecisionRequest | null;
  readonly onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const form = useForm<DecisionFormValues>({
    resolver: zodResolver(decisionFormSchema),
    mode: 'onBlur',
    defaultValues: { decisionNote: '' },
  });

  useEffect(() => {
    if (request) {
      form.reset({ decisionNote: '' });
      setDecisionError(null);
    }
  }, [request, form]);

  const mutation = useMutation({
    mutationFn: (payload: ExceptionDecisionRequest & { readonly note?: string }) =>
      decideOperatingException(
        siteId,
        payload.item.id,
        {
          decision: payload.decision,
          ...(payload.note ? { decisionNote: payload.note } : {}),
          meta: {
            expectedRevision: payload.item.revision,
            idempotencyKey: `exc-decide-${createClientUuidV7()}`,
            reason: payload.note || EXCEPTION_DECISION_LABELS[payload.decision],
          },
        },
        csrfToken,
      ),
    onSuccess: (_updated, variables) => {
      void queryClient.invalidateQueries({ queryKey: scheduleKeys.exceptionsRoot(siteId) });
      notifySuccess(
        variables.decision === 'APPROVE'
          ? '已审批通过，运行例外现已生效'
          : variables.decision === 'REJECT'
            ? '已驳回该运行例外申请'
            : '已撤回该运行例外',
      );
      setDecisionError(null);
      onClose();
    },
    onError: (err) => {
      setDecisionError(scheduleErrorMessage(err, '处理运行例外失败，请稍后重试', 'exception'));
    },
  });

  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) {
          setDecisionError(null);
          onClose();
        }
      }}
    >
      <DialogContent
        className="sm:max-w-dialog-sm"
        onEscapeKeyDown={(event) => {
          if (mutation.isPending) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (mutation.isPending) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{request ? TITLES[request.decision] : ''}</DialogTitle>
          <DialogDescription>
            {request ? `${request.item.title}。${CONSEQUENCES[request.decision]}` : ''}
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-4"
          onSubmit={form.handleSubmit((values) => {
            if (!request) return;
            mutation.mutate({
              item: request.item,
              decision: request.decision,
              ...(values.decisionNote ? { note: values.decisionNote } : {}),
            });
          })}
        >
          <Field data-invalid={Boolean(form.formState.errors.decisionNote)}>
            <FieldLabel htmlFor="decision-note">处理备注（选填）</FieldLabel>
            <Textarea
              id="decision-note"
              rows={3}
              maxLength={500}
              placeholder="例如：租户已改期至下周末 / 维保作业提前结束恢复供冷"
              {...form.register('decisionNote')}
            />
            {form.formState.errors.decisionNote ? (
              <FieldError errors={[form.formState.errors.decisionNote]} />
            ) : (
              <FieldDescription>处理备注将与操作人一起记入运行例外记录</FieldDescription>
            )}
          </Field>

          {decisionError ? (
            <p role="alert" className="text-xs text-destructive">
              {decisionError}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={mutation.isPending}
              onClick={() => {
                setDecisionError(null);
                onClose();
              }}
            >
              取消
            </Button>
            <Button
              type="submit"
              variant={request?.decision === 'REJECT' ? 'destructive' : 'default'}
              disabled={mutation.isPending}
            >
              {mutation.isPending ? '正在处理…' : request ? EXCEPTION_DECISION_LABELS[request.decision] : '提交'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
