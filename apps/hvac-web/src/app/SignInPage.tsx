import { useEffect, useState, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { LoginContextResponse } from '@/api/identity-sign-in';
import { BrandMark } from '@/components/brand-mark';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { Spinner } from '@/components/ui/spinner';
import { SignInIllustration } from './SignInIllustration';

// The identity service owns the login flow and checks the password; this page is only its form.
// Both forms post straight to the identity service on the same origin (docs/specs/sign-in-page.md).
const IDENTITY_PATH = '/identity';
const USERNAME_KEY = 'hvac.sign-in.username';
// 「记住用户名」keeps the name on this computer; without it the name lives only in this tab.
const REMEMBERED_USERNAME_KEY = 'hvac.sign-in.remembered-username';

const OUTCOME_MESSAGES: Record<string, string> = {
  invalid_credentials: '用户名或密码不正确，请重新输入。',
  totp_invalid: '验证码不正确或已使用，请输入认证器上新的验证码。',
  mfa_enrollment_required: '这个账号需要先开通两步验证，请联系管理员。',
  unavailable: '登录服务暂时不可用，请稍后再试。',
};

export type SignInRequest =
  | { kind: 'form'; csrfToken: string; step: 'password' | 'totp'; message?: string }
  | { kind: 'expired' }
  | { kind: 'unavailable' }
  | { kind: 'start' };

export function signInRequestFromContext(context: LoginContextResponse): SignInRequest {
  if (context.status === 'ready') {
    return {
      kind: 'form',
      csrfToken: context.csrfToken,
      step: context.step,
      message: context.error ? OUTCOME_MESSAGES[context.error] ?? OUTCOME_MESSAGES.unavailable : undefined,
    };
  }
  if (context.status === 'expired') {
    return { kind: 'expired' };
  }
  if (context.status === 'unavailable') {
    return { kind: 'unavailable' };
  }
  return { kind: 'start' };
}

function storedUsername(storage: () => Storage, key: string): string {
  try {
    return storage().getItem(key) ?? '';
  } catch {
    return '';
  }
}

function rememberUsername(username: string, onThisComputer: boolean) {
  try {
    window.sessionStorage.setItem(USERNAME_KEY, username);
    if (onThisComputer) window.localStorage.setItem(REMEMBERED_USERNAME_KEY, username);
    else window.localStorage.removeItem(REMEMBERED_USERNAME_KEY);
  } catch {
    // Without storage the field simply starts empty next time.
  }
}

// shadcn login-02 turned around: the brand illustration fills the left, the form sits in a column on the
// right (docs/specs/sign-in-page.md).
export function SignInLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-svh grid-cols-[1fr_560px]">
      <BrandPanel />
      <div className="flex flex-col bg-card px-16 py-10 shadow-[-1px_0_0_var(--border)]">
        <div className="flex flex-1 items-center">
          <div className="w-full max-w-[400px]">{children}</div>
        </div>
        <p className="text-xs text-muted-foreground">© 2026 泉来禾智慧能源</p>
      </div>
    </div>
  );
}

// The illustration's palette: the design system's indigo, teal and amber, with darker grounds in the dark theme.
const ILLUSTRATION_COLORS = [
  '[--ill-blob:#e6ebfd] [--ill-pale:#dde3fa] [--ill-soft:#93a6f4] [--ill-primary:#3f5bd9] [--ill-ink:#1f2a5e] [--ill-card:#ffffff]',
  '[--ill-green:#0e9384] [--ill-amber:#f5b52e] [--ill-amber-deep:#dc9a12] [--ill-skin:#f2c3a0]',
  'dark:[--ill-blob:#1a1d2e] dark:[--ill-pale:#262a40] dark:[--ill-soft:#5b70d6] dark:[--ill-primary:#7b93ff] dark:[--ill-ink:#c9d2ff] dark:[--ill-card:#2a2e45] dark:[--ill-green:#16a394]',
].join(' ');

function BrandPanel() {
  return (
    <div className={`relative flex flex-col justify-between overflow-hidden bg-muted p-12 ${ILLUSTRATION_COLORS}`}>
      <div className="flex items-center gap-3 text-lg font-semibold">
        <BrandMark className="size-8" />
        泉来禾智慧能源
      </div>
      <div className="flex flex-1 items-center justify-center py-6">
        <SignInIllustration className="w-full max-w-[760px]" />
      </div>
      <p className="text-4xl font-semibold tracking-tight">让冷站省下每一度电</p>
    </div>
  );
}

export function SignInNotice({ title, description, action, onAction }: { title: string; description: string; action: string; onAction: () => void }) {
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const resetPending = () => setPending(false);
    window.addEventListener('pageshow', resetPending);
    return () => window.removeEventListener('pageshow', resetPending);
  }, []);

  return (
    <SignInLayout>
      <div data-testid="sign-in-notice" className="flex flex-col gap-6">
        <SignInHeading title={title} description={description} />
        <Button
          type="button"
          className="w-full"
          disabled={pending}
          onClick={() => {
            setPending(true);
            onAction();
          }}
        >
          {pending ? <Spinner /> : null}
          {action}
        </Button>
      </div>
    </SignInLayout>
  );
}

const INPUT = 'h-11 px-3.5 text-base';

function SignInHeading({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-col gap-2">
      <h1 className="text-4xl font-bold tracking-tight">{title}</h1>
      <p className="text-base text-muted-foreground">{description}</p>
    </div>
  );
}

export function SignInForm({ request, onRestart }: { request: Extract<SignInRequest, { kind: 'form' }>; onRestart?: () => void }) {
  const [submitting, setSubmitting] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [rememberedName] = useState(() => storedUsername(() => window.localStorage, REMEMBERED_USERNAME_KEY));
  const [initialUsername] = useState(() => storedUsername(() => window.sessionStorage, USERNAME_KEY) || storedUsername(() => window.localStorage, REMEMBERED_USERNAME_KEY));
  const [remember, setRemember] = useState(rememberedName !== '');
  const [showPassword, setShowPassword] = useState(false);
  const totp = request.step === 'totp';

  useEffect(() => {
    const resetSubmitting = () => setSubmitting(false);
    window.addEventListener('pageshow', resetSubmitting);
    return () => window.removeEventListener('pageshow', resetSubmitting);
  }, []);

  return (
    <SignInLayout>
      <form
        method="post"
        action={`${IDENTITY_PATH}${totp ? '/mfa/totp' : '/login'}`}
        autoComplete={totp ? 'off' : 'on'}
        onSubmit={(event) => {
          const username = new FormData(event.currentTarget).get('username');
          if (typeof username === 'string') rememberUsername(username, remember);
          setSubmitting(true);
        }}
      >
        <input type="hidden" name="csrf_token" value={request.csrfToken} />
        <FieldGroup>
          <SignInHeading title={totp ? '安全确认' : '欢迎回来'} description={totp ? '请输入认证器上的 6 位验证码' : '使用平台账号登录'} />
          {request.message ? (
            <Alert variant="destructive">
              <AlertDescription>{request.message}</AlertDescription>
            </Alert>
          ) : null}
          {totp ? (
            <Field>
              <FieldLabel htmlFor="code">一次性验证码</FieldLabel>
              <Input
                id="code"
                name="code"
                className={INPUT}
                placeholder="6 位数字"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                minLength={6}
                maxLength={6}
                value={totpCode}
                onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                required
                autoFocus
              />
            </Field>
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor="username">用户名</FieldLabel>
                <Input
                  id="username"
                  name="username"
                  className={INPUT}
                  placeholder="请输入用户名"
                  autoComplete="username"
                  defaultValue={initialUsername}
                  required
                  autoFocus={!initialUsername}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="password">密码</FieldLabel>
                <InputGroup className="h-11">
                  <InputGroupInput
                    id="password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    className={INPUT}
                    placeholder="请输入密码"
                    autoComplete="current-password"
                    required
                    autoFocus={Boolean(initialUsername)}
                  />
                  <InputGroupAddon align="inline-end" className="px-1.5">
                    <InputGroupButton
                      type="button"
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword((visible) => !visible)}
                    >
                      {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
              <Field orientation="horizontal">
                <Checkbox id="remember" checked={remember} onCheckedChange={(checked) => setRemember(checked === true)} />
                <FieldLabel htmlFor="remember" className="font-normal">记住用户名</FieldLabel>
              </Field>
            </>
          )}
          <Field className="gap-2">
            <Button type="submit" size="lg" className="h-11 text-base" disabled={submitting}>
              {submitting ? <Spinner /> : null}
              {totp ? '确认' : '登录'}
            </Button>
            {totp && onRestart ? (
              <Button type="button" variant="outline" className="h-10 text-sm" disabled={submitting} onClick={onRestart}>
                返回重新登录
              </Button>
            ) : null}
          </Field>
        </FieldGroup>
      </form>
    </SignInLayout>
  );
}
