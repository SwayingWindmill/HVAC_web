import { useEffect, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import type { DemandBillingMode, SiteDemandPolicy } from '@/api/generated/platformGateway.gen';
import { platformGatewayClient } from '@/api/platform-client';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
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
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { DEMAND_BILLING_MODE_LABEL } from '@/features/savings/savings-model';
import { notifySuccess } from '@/lib/toast';
import { isOneOf } from '@/lib/typed';
import { billingKeys, describeBillingApiError, isBillingRevisionConflict } from '../query';

const BILLING_MODES = ['NONE', 'MONTHLY_MAX_KW', 'TOU_PERIOD_MAX_KW'] as const satisfies readonly DemandBillingMode[];

const MAX_DEMAND_RATE_PER_KW = 99_999_999.9999;
const MIN_CONTRACT_DEMAND_KW = 0.01;
const MAX_DEMAND_KW = 9_999_999_999.99;
const MIN_WARNING_SHARE_PCT = 0.01;
const MAX_WARNING_SHARE_PCT = 100;
const MAX_DEMAND_REASON_LENGTH = 1000;

const nonNegativeNum = (label: string, max: number) =>
  z.string().trim().min(1, { message: `请填写${label}` }).refine(
    (raw) => {
      const value = Number(raw);
      return Number.isFinite(value) && value >= 0 && value <= max;
    },
    { message: `${label}须在 0 至 ${max} 之间` },
  );

const demandPolicyFormSchema = z.object({
  enabled: z.boolean(),
  billingMode: z.enum(['NONE', 'MONTHLY_MAX_KW', 'TOU_PERIOD_MAX_KW']),
  monthlyDemandRateInput: nonNegativeNum('月度需量单价', MAX_DEMAND_RATE_PER_KW),
  contractDemandInput: z.string().trim().refine(
    (raw) => {
      if (raw === '') return true;
      const value = Number(raw);
      return Number.isFinite(value) && value >= MIN_CONTRACT_DEMAND_KW && value <= MAX_DEMAND_KW;
    },
    { message: `合同需量须在 ${MIN_CONTRACT_DEMAND_KW} 至 ${MAX_DEMAND_KW} 之间` },
  ),
  targetDemandInput: nonNegativeNum('目标需量上限', MAX_DEMAND_KW),
  warningSharePctInput: z.string().trim().min(1, { message: '请填写预警比例' }).refine(
    (raw) => {
      const value = Number(raw);
      return Number.isFinite(value) && value >= MIN_WARNING_SHARE_PCT && value <= MAX_WARNING_SHARE_PCT;
    },
    { message: `预警比例须在 ${MIN_WARNING_SHARE_PCT} 至 ${MAX_WARNING_SHARE_PCT} 之间` },
  ),
  staggerMinutesInput: z.string().trim().min(1, { message: '请填写错峰启动间隔' }).refine(
    (raw) => /^\d+$/.test(raw) && Number(raw) >= 0 && Number(raw) <= 120,
    { message: '错峰启动间隔须为 0 至 120 之间的整数分钟' },
  ),
  note: z.string().trim().max(1000, { message: '说明不能超过 1000 字' }),
  reason: z.string().trim().min(1, { message: '请填写本次变更原因' }).max(MAX_DEMAND_REASON_LENGTH, { message: `变更原因不能超过 ${MAX_DEMAND_REASON_LENGTH} 字` }),
}).superRefine((values, ctx) => {
  const contract = values.contractDemandInput === '' ? null : Number(values.contractDemandInput);
  const target = Number(values.targetDemandInput);
  if (contract !== null && Number.isFinite(contract) && Number.isFinite(target)) {
    const roundedContractDemand = Math.round(contract * 100) / 100;
    if (target > roundedContractDemand) {
      ctx.addIssue({ code: 'custom', path: ['targetDemandInput'], message: '目标需量上限不能高于合同需量上限' });
    }
  }
});

type DemandPolicyFormValues = z.infer<typeof demandPolicyFormSchema>;

function initialValues(policy: SiteDemandPolicy): DemandPolicyFormValues {
  return {
    enabled: policy.enabled,
    billingMode: policy.billingMode,
    monthlyDemandRateInput: String(policy.monthlyDemandRatePerKW),
    contractDemandInput: policy.contractDemandKW === null ? '' : String(policy.contractDemandKW),
    targetDemandInput: String(policy.targetDemandKW),
    warningSharePctInput: String(Math.round(policy.warningShare * 10_000) / 100),
    staggerMinutesInput: String(policy.staggerStartIntervalMinutes),
    note: policy.note,
    reason: policy.revision > 0 ? '调整站点需量控制策略' : '配置站点需量控制策略',
  };
}

export interface DemandPolicyDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly siteId: string;
  readonly policy: SiteDemandPolicy;
  readonly csrfToken: string;
  readonly onRefreshPolicy: () => Promise<boolean>;
  readonly onNotice: (message: string) => void;
}

export function DemandPolicyDialog({
  open,
  onOpenChange,
  siteId,
  policy,
  csrfToken,
  onRefreshPolicy,
  onNotice,
}: DemandPolicyDialogProps) {
  const queryClient = useQueryClient();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [revisionConflict, setRevisionConflict] = useState(false);

  const form = useForm<DemandPolicyFormValues>({
    resolver: zodResolver(demandPolicyFormSchema),
    mode: 'onBlur',
    defaultValues: initialValues(policy),
  });

  useEffect(() => {
    if (open) {
      form.reset(initialValues(policy));
      setSubmitError(null);
      setRevisionConflict(false);
    }
  }, [open, policy, form]);

  const saveMutation = useMutation({
    mutationFn: async (values: DemandPolicyFormValues) => {
      const contractDemandKW = values.contractDemandInput === '' ? null : Number(values.contractDemandInput);
      const res = await platformGatewayClient.upsertSiteDemandPolicy(
        siteId,
        {
          enabled: values.enabled,
          billingMode: values.billingMode,
          monthlyDemandRatePerKW: Number(values.monthlyDemandRateInput),
          contractDemandKW,
          targetDemandKW: Number(values.targetDemandInput),
          warningShare: Number(values.warningSharePctInput) / 100,
          staggerStartIntervalMinutes: Number(values.staggerMinutesInput),
          note: values.note.trim(),
          meta: {
            expectedRevision: policy.revision,
            idempotencyKey: crypto.randomUUID(),
            reason: values.reason.trim(),
          },
        },
        csrfToken,
      );
      return res.data;
    },
    onSuccess: async (saved) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: billingKeys.demandPolicy(siteId) }),
        queryClient.invalidateQueries({ queryKey: ['demand-shaving', siteId] }),
      ]);
      const msg = saved.enabled
        ? `已更新需量控制策略（${DEMAND_BILLING_MODE_LABEL[saved.billingMode]}）`
        : '已保存需量控制策略（当前未启用预警）';
      onNotice(msg);
      notifySuccess(msg);
      onOpenChange(false);
    },
    onError: (error) => {
      setRevisionConflict(isBillingRevisionConflict(error));
      setSubmitError(describeBillingApiError(error, '保存需量控制策略失败，请稍后重试'));
    },
  });

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saveMutation.isPending) onOpenChange(next); }}>
      <DialogContent
        showCloseButton={!saveMutation.isPending}
        onEscapeKeyDown={(event) => { if (saveMutation.isPending) event.preventDefault(); }}
        onPointerDownOutside={(event) => { if (saveMutation.isPending) event.preventDefault(); }}
        className="sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>配置需量控制策略</DialogTitle>
          <DialogDescription>
            设置两部制电价的需量计费方式、控制上限和预警比例。系统据此评估负荷预测与当前 15 分钟窗口风险，不会绕过确认自动下发指令。
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-4"
          noValidate
          onSubmit={form.handleSubmit((values) => {
            setSubmitError(null);
            setRevisionConflict(false);
            saveMutation.mutate(values);
          })}
        >
          {submitError ? (
            <Alert variant="destructive">
              <AlertTitle>无法保存需量控制策略</AlertTitle>
              <AlertDescription className="space-y-2">
                <p>{submitError}</p>
                {revisionConflict ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void onRefreshPolicy().then(
                        (ok) => {
                          if (!ok) return;
                          setRevisionConflict(false);
                          setSubmitError(null);
                        },
                        () => {
                          // Keep conflict alert visible so the operator can retry refreshing.
                        },
                      );
                    }}
                  >
                    刷新最新策略后重填
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="flex items-center justify-between gap-3 rounded-lg border border-divider bg-muted/40 px-3.5 py-2.5">
            <div>
              <p className="text-sm font-medium text-foreground">启用需量预警与削峰评估</p>
              <p className="text-xs text-muted-foreground">关闭时仅保留参数存档，不触发预警与削峰建议</p>
            </div>
            <Controller
              control={form.control}
              name="enabled"
              render={({ field }) => (
                <Switch checked={field.value} disabled={saveMutation.isPending} onCheckedChange={field.onChange} aria-label="启用需量预警与削峰评估" />
              )}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field data-invalid={Boolean(form.formState.errors.billingMode) || undefined}>
              <FieldLabel htmlFor="demand-billing-mode">需量计费方式</FieldLabel>
              <Controller
                control={form.control}
                name="billingMode"
                render={({ field }) => (
                  <Select
                    value={field.value}
                    disabled={saveMutation.isPending}
                    onValueChange={(value) => { if (isOneOf(BILLING_MODES, value)) field.onChange(value); }}
                  >
                    <SelectTrigger id="demand-billing-mode" aria-label="需量计费方式">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {BILLING_MODES.map((mode) => (
                        <SelectItem key={mode} value={mode}>{DEMAND_BILLING_MODE_LABEL[mode]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[form.formState.errors.billingMode]} />
            </Field>

            <Field data-invalid={Boolean(form.formState.errors.monthlyDemandRateInput) || undefined}>
              <FieldLabel htmlFor="demand-rate-input">月度需量单价（元/kW）</FieldLabel>
              <Input id="demand-rate-input" inputMode="decimal" placeholder="例如 38" disabled={saveMutation.isPending} {...form.register('monthlyDemandRateInput')} />
              <FieldError errors={[form.formState.errors.monthlyDemandRateInput]} />
            </Field>

            <Field data-invalid={Boolean(form.formState.errors.contractDemandInput) || undefined}>
              <FieldLabel htmlFor="demand-contract-input">合同需量上限（kW，选填）</FieldLabel>
              <Input id="demand-contract-input" inputMode="decimal" placeholder="例如 1200" disabled={saveMutation.isPending} {...form.register('contractDemandInput')} />
              <FieldError errors={[form.formState.errors.contractDemandInput]} />
            </Field>

            <Field data-invalid={Boolean(form.formState.errors.targetDemandInput) || undefined}>
              <FieldLabel htmlFor="demand-target-input">目标控制上限（kW）</FieldLabel>
              <Input id="demand-target-input" inputMode="decimal" placeholder="例如 1000" disabled={saveMutation.isPending} {...form.register('targetDemandInput')} />
              <FieldError errors={[form.formState.errors.targetDemandInput]} />
            </Field>

            <Field data-invalid={Boolean(form.formState.errors.warningSharePctInput) || undefined}>
              <FieldLabel htmlFor="demand-warning-share">预警比例（%）</FieldLabel>
              <Input id="demand-warning-share" inputMode="decimal" placeholder="例如 90" disabled={saveMutation.isPending} {...form.register('warningSharePctInput')} />
              <FieldDescription>达到上限该比例时提前预警</FieldDescription>
              <FieldError errors={[form.formState.errors.warningSharePctInput]} />
            </Field>

            <Field data-invalid={Boolean(form.formState.errors.staggerMinutesInput) || undefined}>
              <FieldLabel htmlFor="demand-stagger-minutes">错峰启动间隔（分钟）</FieldLabel>
              <Input id="demand-stagger-minutes" inputMode="numeric" placeholder="例如 15" disabled={saveMutation.isPending} {...form.register('staggerMinutesInput')} />
              <FieldError errors={[form.formState.errors.staggerMinutesInput]} />
            </Field>
          </div>

          <Field data-invalid={Boolean(form.formState.errors.note) || undefined}>
            <FieldLabel htmlFor="demand-note-input">备注说明（选填）</FieldLabel>
            <Textarea id="demand-note-input" rows={2} placeholder="例如：按供电局核定合同需量执行" disabled={saveMutation.isPending} {...form.register('note')} />
            <FieldError errors={[form.formState.errors.note]} />
          </Field>

          <Field data-invalid={Boolean(form.formState.errors.reason) || undefined}>
            <FieldLabel htmlFor="demand-reason-input">变更原因</FieldLabel>
            <Input id="demand-reason-input" placeholder="例如：更新夏季需量目标上限" disabled={saveMutation.isPending} {...form.register('reason')} />
            <FieldError errors={[form.formState.errors.reason]} />
          </Field>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={saveMutation.isPending} onClick={() => onOpenChange(false)}>取消</Button>
            <Button type="submit" disabled={saveMutation.isPending}>{saveMutation.isPending ? '正在保存…' : '保存需量策略'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
