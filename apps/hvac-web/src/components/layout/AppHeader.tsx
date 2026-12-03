import { lazy, Suspense, useEffect, useState } from 'react';
import { Bell, Menu, Search } from 'lucide-react';
import { useShellSnapshot } from '@/app/ShellRuntimeContext';
import { Button } from '@/components/ui/button';
import { useSidebar } from '@/components/ui/sidebar';
import { Kbd } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { NavUser } from './NavUser';
import { ScopeSwitcher } from './ScopeSwitcher';
import { useNotifications } from '@/features/notifications/use-notifications';
import { ControlModeChip } from '@/features/control/components/ControlModeChip';
import { BrandMark } from '@/components/brand-mark';
import { cn } from '@/lib/utils';

import { TenantSwitcher } from '@/components/layout/TenantSwitcher';

const LazyCommandSearch = lazy(() =>
  import('./CommandSearch').then((mod) => ({ default: mod.CommandSearch })),
);

interface AppHeaderProps {
  /** The Site the operator works in; the bell counts its alarms happening now that nobody acknowledged. */
  readonly siteId?: string;
  /** Remembered workspace Site when currently viewing a platform-wide route. */
  readonly preferredSiteId?: string;
  readonly principalName: string;
  readonly principalRole: string;
  readonly csrfToken: string;
  readonly onNavigate: (target: string) => void;
  readonly onLogout: () => void;
  readonly loggingOut?: boolean;
  /** Present on Site pages, where the assistant has a Site to answer about. */
  readonly assistant?: { readonly open: boolean; readonly onToggle: () => void };
}

function siteTarget(path: string, siteId?: string): string {
  return siteId ? `${path}?site=${encodeURIComponent(siteId)}` : path;
}

/** The top bar across the whole window: product mark and Site on the left, search, notifications and the user on the right. */
export function AppHeader({
  siteId,
  preferredSiteId,
  principalName,
  principalRole,
  csrfToken,
  onNavigate,
  onLogout,
  loggingOut,
  assistant,
}: AppHeaderProps) {
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandMounted, setCommandMounted] = useState(false);
  const snapshot = useShellSnapshot();
  const { setOpenMobile } = useSidebar();
  const canReadSite = snapshot.principal?.authorization.capabilities.includes('site.read') ?? false;
  const { unread } = useNotifications(siteId);
  const linkSiteId = siteId ?? preferredSiteId;
  const overviewHref = siteTarget('/overview', linkSiteId);
  const notificationsHref = siteTarget('/notifications', linkSiteId);

  useEffect(() => {
    if (commandOpen) setCommandMounted(true);
  }, [commandOpen]);

  useEffect(() => {
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen((current) => !current);
      }
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, []);

  return (
    <>
      <header className="sticky top-0 z-40 flex h-(--header-height) w-full shrink-0 items-center gap-2 border-b bg-card pr-3 pl-3 sm:pr-4 sm:pl-[18px] print:hidden">
        {/* Below md the sidebar is a drawer; this is the only way to open it. */}
        <Button variant="ghost" size="icon" className="-ml-1 md:hidden" aria-label="打开导航" onClick={() => setOpenMobile(true)}>
          <Menu className="size-4" aria-hidden="true" />
        </Button>
        <a
          href={overviewHref}
          aria-label="泉来禾智慧能源，回到总览"
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
            event.preventDefault();
            onNavigate(overviewHref);
          }}
          className="flex shrink-0 rounded-[7px] outline-none focus-visible:ring-3 focus-visible:ring-ring-soft"
        >
          <BrandMark className="size-7" />
        </a>
        <div className="flex min-w-0 items-center gap-2">
          <TenantSwitcher />
          <span className="mx-0.5 hidden text-xl font-light text-border sm:inline" aria-hidden="true">/</span>
          <ScopeSwitcher />
          {siteId ? <span className="hidden shrink-0 sm:contents"><ControlModeChip siteId={siteId} /></span> : null}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
          <Button
            variant="outline"
            onClick={() => setCommandOpen(true)}
            aria-label="搜索页面与设备"
            aria-keyshortcuts="Control+K"
            className="size-8 justify-center bg-muted px-0 font-normal text-subtle-foreground shadow-none hover:bg-muted hover:text-muted-foreground lg:w-[280px] lg:justify-start lg:gap-2 lg:px-2.5"
          >
            <Search className="size-3.5" aria-hidden="true" />
            <span className="hidden flex-1 text-left lg:inline">搜索页面与设备</span>
            <Kbd className="hidden lg:inline-flex">Ctrl K</Kbd>
          </Button>
          {assistant !== undefined ? (
            <Button
              variant="outline"
              className={cn('gap-1.5 max-sm:size-8 max-sm:px-0', assistant.open && 'border-input-hover bg-accent text-foreground')}
              aria-label="AI 助手"
              aria-pressed={assistant.open}
              onClick={assistant.onToggle}
            >
              <BrandMark className="size-3.5 text-primary" />
              <span className="max-sm:hidden">AI 助手</span>
            </Button>
          ) : null}
          {linkSiteId && canReadSite ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="icon"
                  className="relative text-muted-foreground"
                  aria-label={unread > 0 ? `通知，${unread} 条未读` : '通知'}
                  onClick={() => onNavigate(notificationsHref)}
                >
                  <Bell className="size-[15px]" />
                  {unread > 0 ? (
                    <span className="absolute -top-1.5 -right-1.5 min-w-4 rounded-full bg-primary px-1 font-mono text-micro leading-4 font-semibold text-primary-foreground tabular-nums ring-2 ring-card" aria-hidden="true">
                      {unread > 99 ? '99+' : unread}
                    </span>
                  ) : null}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {unread > 0 ? `通知 · ${unread} 条未读` : '查看通知'}
              </TooltipContent>
            </Tooltip>
          ) : null}
          <NavUser
            name={principalName}
            role={principalRole}
            csrfToken={csrfToken}
            onNavigate={onNavigate}
            onLogout={onLogout}
            loggingOut={loggingOut}
          />
        </div>
      </header>

      {commandMounted ? (
        <Suspense fallback={null}>
          <LazyCommandSearch
            open={commandOpen}
            onOpenChange={setCommandOpen}
            onNavigate={onNavigate}
            onToggleAssistant={assistant?.onToggle}
            assistantOpen={assistant?.open}
          />
        </Suspense>
      ) : null}
    </>
  );
}
