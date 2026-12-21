import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { LogicalSize } from '@tauri-apps/api/dpi';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { FolderKanban } from 'lucide-react';

import { Sidebar } from './components/Sidebar';
import { WindowTitleBar } from './components/WindowTitleBar';
import { TopBar } from './components/TopBar';
import { ActionGrid } from './components/ActionGrid';
import { SettingsModal } from './components/SettingsModal';
import { CommandPalette } from './components/CommandPalette';
import { AiControlPanel } from './components/AiControlPanel';
import { ToastContainer } from './components/ToastContainer';
import { PortPanel } from './components/PortPanel';

import { flushPersistence, retryPersistence, useStore } from './store';
import { reconcileShellSessions } from './utils/shellSessions';
import { forceCloseWindow, guardWindowClose, requestWindowClose } from './utils/windowClose';
import { useTranslation } from 'react-i18next';
import { eventMatchesShortcut, toGlobalShortcutAccelerator } from './utils/shortcuts';
import { toast } from './utils/toast';
import { extractLocalUrls, extractPortConflict } from './utils/logInsights';
import { consumeManuallyStoppedPid, useCommandRunner } from './hooks/useCommandRunner';
import { useResolvedTheme } from './hooks/useResolvedTheme';
import {
  appendTerminalOutput,
  commandOutputKey,
  pruneCommandOutput,
  COMMAND_STATUS_EVENT,
  TERMINAL_OUTPUT_EVENT,
  requestTerminalFit,
  type CommandStatusPayload,
  type TerminalOutputPayload,
} from './utils/terminal';
import './App.css';

const TerminalPanel = lazy(() => import('./components/TerminalPanel'));

function shouldIgnoreShortcutEvent(target: EventTarget | null) {
  const element = target instanceof HTMLElement ? target : null;
  if (!element) {
    return false;
  }

  if (element.closest('[data-shortcut-recorder="true"]')) {
    return true;
  }

  if (element.closest('.xterm')) {
    return false;
  }

  const tagName = element.tagName.toLowerCase();
  return tagName === 'input'
    || tagName === 'textarea'
    || tagName === 'select'
    || Boolean(element.closest('[contenteditable="true"]'));
}

function App() {
  const projects = useStore((state) => state.projects);
  const activeProjectId = useStore((state) => state.activeProjectId);
  const globalSettings = useStore((state) => state.globalSettings);
  const hydrate = useStore((state) => state.hydrate);
  const hydrated = useStore((state) => state.hydrated);
  const hydrationError = useStore((state) => state.hydrationError);
  const persistenceError = useStore((state) => state.persistenceError);
  const projectTerminals = useStore((state) => state.projectTerminals);
  const isTerminalOpen = useStore((state) => state.isTerminalOpen);
  const terminalHeight = useStore((state) => state.terminalHeight);
  const setTerminalOpen = useStore((state) => state.setTerminalOpen);
  const setTerminalHeight = useStore((state) => state.setTerminalHeight);
  const toggleTerminal = useStore((state) => state.toggleTerminal);
  const activeCommandByProject = useStore((state) => state.activeCommandByProject);
  const windowState = useStore((state) => state.windowState);
  const setWindowState = useStore((state) => state.setWindowState);
  const { stopCommand, stopAllCommands } = useCommandRunner();
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isPortPanelOpen, setIsPortPanelOpen] = useState(false);
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [isAiControlOpen, setIsAiControlOpen] = useState(false);
  const [isDraggingState, setIsDraggingState] = useState(false);
  const [mountedTerminalProjectIds, setMountedTerminalProjectIds] = useState<string[]>([]);
  const isDragging = useRef(false);
  const restoredWindowRef = useRef(false);

  const { t, i18n } = useTranslation();
  const appWindow = useMemo(() => getCurrentWindow(), []);
  const resolvedTheme = useResolvedTheme();

  // ── Derived values ─────────────────────────────────────────────
  const activeProject = projects.find((project) => project.id === activeProjectId);
  const currentRunningCommand = activeProject && activeProjectId
    ? activeProject.commands.find((command) => command.id === activeCommandByProject[activeProjectId] && command.status === 'running')
      ?? activeProject.commands.find((command) => command.status === 'running')
      ?? null
    : null;
  const terminalTitle = currentRunningCommand && activeProject
    ? t('Terminal - {{project}} : {{command}}', {
      project: activeProject.name,
      command: currentRunningCommand.label,
    })
    : t('Terminal - Idle');
  const terminalVisible = isTerminalOpen;

  const renderedTerminalProjectIds = useMemo(() => {
    if (!hydrated) {
      return [] as string[];
    }

    if (!activeProjectId) {
      return mountedTerminalProjectIds;
    }

    return mountedTerminalProjectIds.includes(activeProjectId)
      ? mountedTerminalProjectIds
      : [...mountedTerminalProjectIds, activeProjectId];
  }, [activeProjectId, hydrated, mountedTerminalProjectIds]);
  const shouldRenderTerminalPanel = renderedTerminalProjectIds.length > 0;

  const toggleTerminalWithFit = useCallback(() => {
    toggleTerminal();
    window.setTimeout(() => requestTerminalFit(), 40);
  }, [toggleTerminal]);

  // ── Helpers ────────────────────────────────────────────────────
  useEffect(() => { void hydrate(); }, [hydrate]);

  useEffect(() => {
    if (!hydrated || restoredWindowRef.current) return;
    restoredWindowRef.current = true;
    if (!windowState) return;

    void (async () => {
      try {
        if (windowState.maximized) {
          await appWindow.maximize();
        } else {
          await appWindow.setSize(new LogicalSize(windowState.width, windowState.height));
        }
      } catch (error) {
        console.warn('Failed to restore window state:', error);
      }
    })();
  }, [appWindow, hydrated, windowState]);

  useEffect(() => {
    if (!hydrated) return undefined;
    let timer = 0;

    const persistCurrentWindowState = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void (async () => {
          try {
            const maximized = await appWindow.isMaximized();
            const current = useStore.getState().windowState;
            if (maximized) {
              setWindowState({
                width: current?.width ?? Math.max(860, window.innerWidth),
                height: current?.height ?? Math.max(560, window.innerHeight),
                maximized: true,
              });
              return;
            }
            const [innerSize, scaleFactor] = await Promise.all([
              appWindow.innerSize(),
              appWindow.scaleFactor(),
            ]);
            const logical = innerSize.toLogical(scaleFactor);
            setWindowState({
              width: Math.round(logical.width),
              height: Math.round(logical.height),
              maximized: false,
            });
          } catch (error) {
            console.warn('Failed to capture window state:', error);
          }
        })();
      }, 250);
    };

    window.addEventListener('resize', persistCurrentWindowState);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', persistCurrentWindowState);
    };
  }, [appWindow, hydrated, setWindowState]);

  useEffect(() => {
    if (!hydrated) return;
    void reconcileShellSessions(new Set(Object.values(projectTerminals).flatMap((state) => state.tabs.map((tab) => tab.id)))).catch(console.error);
    pruneCommandOutput(new Set(projects.flatMap((project) => project.commands.map((command) => commandOutputKey(project.id, command.id)))));
  }, [hydrated, projectTerminals, projects]);

  useEffect(() => guardWindowClose(
    appWindow,
    flushPersistence,
    (error) => toast.error(String(error)),
    (error) => window.confirm(
      t('配置尚未保存：{{error}}\n\n是否仍要退出并放弃本次未保存的更改？取消后可重试保存。', { error: String(error) }),
    ),
    {
      shouldMinimizeToTray: () => useStore.getState().globalSettings.minimizeToTrayOnClose,
      hideWindow: () => appWindow.hide(),
    },
  ), [appWindow, t]);

  // Sync running services into the native system tray menu.
  useEffect(() => {
    if (!hydrated) return;
    const runningItems = projects.flatMap((project) => (
      project.commands
        .filter((command) => command.status === 'running')
        .map((command) => ({
          projectId: project.id,
          commandId: command.id,
          projectName: project.name,
          commandLabel: command.label,
        }))
    ));
    void invoke('sync_tray_menu', { items: runningItems }).catch((err) => console.warn('Failed to sync tray menu:', err));
  }, [hydrated, projects]);

  // Listen to native system tray actions.
  useEffect(() => {
    const unlistenStop = listen<{ projectId: string; commandId: string }>('tray-stop-command', (event) => {
      void stopCommand(event.payload.projectId, event.payload.commandId).catch((error) => toast.error(String(error)));
    });
    const unlistenStopAll = listen('tray-stop-all', () => {
      void stopAllCommands().catch((error) => toast.error(String(error)));
    });
    const unlistenQuit = listen('tray-quit-requested', () => {
      void forceCloseWindow(
        appWindow,
        flushPersistence,
        (error) => toast.error(String(error)),
        (error) => window.confirm(
          t('配置尚未保存：{{error}}\n\n是否仍要退出并放弃本次未保存的更改？取消后可重试保存。', { error: String(error) }),
        ),
      );
    });
    return () => {
      void unlistenStop.then((fn) => fn());
      void unlistenStopAll.then((fn) => fn());
      void unlistenQuit.then((fn) => fn());
    };
  }, [appWindow, stopAllCommands, stopCommand, t]);

  // Register optional global shortcut to summon / hide FlashRun from anywhere.
  useEffect(() => {
    if (!hydrated || !globalSettings.globalWindowShortcut) return undefined;
    const accelerator = toGlobalShortcutAccelerator(globalSettings.globalWindowShortcut);
    let active = true;
    let registeredAccelerator: string | null = null;

    void (async () => {
      try {
        const plugin = await import('@tauri-apps/plugin-global-shortcut');
        if (!active) return;
        if (await plugin.isRegistered(accelerator)) {
          await plugin.unregister(accelerator);
        }
        await plugin.register(accelerator, async (event) => {
          if (event.state !== 'Pressed') return;
          try {
            const visible = await appWindow.isVisible();
            const minimized = await appWindow.isMinimized();
            const focused = await appWindow.isFocused();
            if (visible && !minimized && focused) {
              await appWindow.hide();
            } else {
              await appWindow.unminimize();
              await appWindow.show();
              await appWindow.setFocus();
            }
          } catch (error) {
            console.warn('Global shortcut window toggle failed:', error);
          }
        });
        registeredAccelerator = accelerator;
      } catch (error) {
        console.warn('Failed to register global shortcut:', error);
        if (active) {
          toast.warning(t('全局快捷键 {{shortcut}} 注册失败：可能已被其他应用占用。', { shortcut: accelerator }));
        }
      }
    })();

    return () => {
      active = false;
      if (registeredAccelerator) {
        const toRemove = registeredAccelerator;
        void import('@tauri-apps/plugin-global-shortcut')
          .then((plugin) => plugin.unregister(toRemove))
          .catch(() => {});
      }
    };
  }, [appWindow, globalSettings.globalWindowShortcut, hydrated, t]);

  useEffect(() => {
    if (!hydrated || !activeProjectId) return;
    setMountedTerminalProjectIds((current) => {
      return current.includes(activeProjectId) ? current : [...current, activeProjectId];
    });
  }, [activeProjectId, hydrated]);

  useEffect(() => {
    const availableIds = new Set(projects.map((p) => p.id));
    setMountedTerminalProjectIds((current) => current.filter((id) => availableIds.has(id)));
  }, [projects]);

  useEffect(() => { i18n.changeLanguage(globalSettings.language || 'zh'); }, [globalSettings.language, i18n]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolvedTheme === 'dark');
  }, [resolvedTheme]);

  useEffect(() => {
    if (!hydrated) return;
    void appWindow.setTitle(terminalTitle).catch((err) => console.warn('Failed to update window title:', err));
  }, [appWindow, hydrated, terminalTitle]);

  useEffect(() => {
    if (!hydrated) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        !event.repeat
        && (event.ctrlKey || event.metaKey)
        && !event.altKey
        && !event.shiftKey
        && event.code === 'KeyK'
        && !(event.target instanceof HTMLElement && event.target.closest('[data-shortcut-recorder="true"]'))
      ) {
        event.preventDefault();
        event.stopPropagation();
        setIsPaletteOpen((value) => !value);
        return;
      }

      if (shouldIgnoreShortcutEvent(event.target)) return;
      if (!eventMatchesShortcut(event, globalSettings.terminalToggleShortcut)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      toggleTerminalWithFit();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [globalSettings.terminalToggleShortcut, hydrated, toggleTerminalWithFit]);

  useEffect(() => {
    const tailByCommand = new Map<string, string>();
    const unlistenPromise = listen<TerminalOutputPayload>(TERMINAL_OUTPUT_EVENT, (event) => {
      const state = useStore.getState();
      if (!state.projects.some((project) => project.id === event.payload.projectId && project.commands.some((command) => command.id === event.payload.commandId))) return;
      appendTerminalOutput(event.payload);

      const key = commandOutputKey(event.payload.projectId, event.payload.commandId);
      const combined = (tailByCommand.get(key) ?? '') + event.payload.data;
      tailByCommand.set(key, combined.slice(-512));

      const existingUrls = state.commandRuntimeByKey[key]?.detectedUrls ?? [];
      const nextUrls = extractLocalUrls(combined, existingUrls);
      const conflict = extractPortConflict(combined);
      if (nextUrls !== existingUrls || conflict !== null) {
        state.recordCommandOutputInsights(event.payload.projectId, event.payload.commandId, nextUrls, conflict);
      }
    });
    return () => { unlistenPromise.then((unlisten) => unlisten()); };
  }, []);

  useEffect(() => {
    const unlistenPromise = listen<CommandStatusPayload>(COMMAND_STATUS_EVENT, (event) => {
      const state = useStore.getState();
      const project = state.projects.find((item) => item.id === event.payload.projectId);
      const command = project?.commands.find((item) => item.id === event.payload.commandId);
      if (!command) return;

      if (event.payload.status === 'started') {
        // AI bridge starts are initiated by a native Tauri command, so the
        // frontend may still show the saved idle state when this event arrives.
        // Accept a fresh idle/null command while protecting an already-bound
        // command from a stale start event.
        if (command.pid !== null && command.pid !== event.payload.pid) return;
        state.updateCommand(event.payload.projectId, event.payload.commandId, {
          status: 'running',
          pid: event.payload.pid,
        });
        return;
      }

      if (command.pid !== event.payload.pid) return;
      const wasManuallyStopped = consumeManuallyStoppedPid(event.payload.pid);
      state.markCommandExited(event.payload.projectId, event.payload.commandId, wasManuallyStopped ? null : event.payload.exitCode);
      state.updateCommand(event.payload.projectId, event.payload.commandId, { status: 'idle', pid: null });
      state.syncProjectActiveCommand(event.payload.projectId);
      if (!wasManuallyStopped && event.payload.exitCode !== null && event.payload.exitCode !== 0) {
        toast.warning(t('命令“{{command}}”异常退出（退出码 {{code}}）。', {
          command: command.label,
          code: event.payload.exitCode,
        }));
      }
      requestTerminalFit();
    });
    return () => { unlistenPromise.then((unlisten) => unlisten()); };
  }, [t]);

  useEffect(() => {
    if (!terminalVisible) return;
    requestTerminalFit();
    const timer = window.setTimeout(() => requestTerminalFit(), 120);
    return () => window.clearTimeout(timer);
  }, [activeProjectId, terminalHeight, terminalVisible]);

  // ── Terminal drag handler ──────────────────────────────────────
  const handleDragStart = (event: React.MouseEvent) => {
    event.preventDefault();
    isDragging.current = true;
    setIsDraggingState(true);

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isDragging.current) return;
      setTerminalHeight(window.innerHeight - moveEvent.clientY);
    };
    const handleMouseUp = () => {
      isDragging.current = false;
      setIsDraggingState(false);
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      requestTerminalFit();
    };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  };

  const handleOpenSettings = () => setIsSettingsOpen(true);

  return (
    <div
      className="relative flex h-screen w-full flex-col overflow-hidden bg-slate-100/80 font-sans text-slate-800 transition-colors duration-300 dark:bg-[#0A0F1A] dark:text-slate-300"
    >
      {hydrationError && <div role="alert" className="absolute inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-slate-950 p-8 text-slate-100">
        <p>{t('配置读取失败，原文件未被覆盖。请修复配置或从备份恢复后重试。')}</p>
        <pre className="max-w-full whitespace-pre-wrap text-sm">{hydrationError}</pre>
        <button className="rounded bg-blue-600 px-4 py-2" onClick={() => void hydrate()}>{t('重试读取')}</button>
        <button onClick={() => void requestWindowClose(appWindow, (error) => toast.error(String(error)))}>{t('退出')}</button>
      </div>}
      {persistenceError && <div role="alert" className="z-50 bg-amber-100 p-2 text-sm text-amber-950">
        {t('配置未保存：{{error}}', { error: persistenceError })}
        <button className="ml-2 underline" onClick={() => void retryPersistence().catch(console.error)}>{t('重试保存')}</button>
      </div>}
      <WindowTitleBar onOpenCommandPalette={() => setIsPaletteOpen(true)} />

      <div className="flex min-h-0 flex-1 overflow-hidden bg-slate-100/60 dark:bg-[#0B1120]">
        <Sidebar onOpenSettings={handleOpenSettings} />

        <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-slate-50/70 dark:bg-[#0B1120]">
          {activeProject ? (
            <>
              <TopBar
                isTerminalOpen={isTerminalOpen}
                onTerminalToggle={toggleTerminalWithFit}
                onOpenPortPanel={() => setIsPortPanelOpen(true)}
                onOpenAiControl={() => setIsAiControlOpen(true)}
              />

              <div className="w-full flex-1 overflow-y-auto no-scrollbar bg-slate-50/40 dark:bg-[#0B1120]">
                <ActionGrid />
              </div>

              {shouldRenderTerminalPanel && (
                <div
                  className={`relative shrink-0 overflow-hidden ${isDraggingState ? '' : 'transition-[height,opacity] duration-200'}`}
                  style={{
                    height: terminalVisible ? terminalHeight : 0,
                    opacity: terminalVisible ? 1 : 0,
                  }}
                  aria-hidden={!terminalVisible}
                >
                  <div
                    onMouseDown={handleDragStart}
                    className={`group absolute -top-1 left-0 z-30 flex h-2 w-full items-center justify-center ${terminalVisible ? 'cursor-ns-resize' : 'pointer-events-none opacity-0'}`}
                    title={t('拖拽调整终端高度')}
                  >
                    <div className="h-[3px] w-10 rounded-full bg-slate-300/90 transition-colors group-hover:bg-blue-400 dark:bg-slate-700/90 dark:group-hover:bg-blue-500" />
                  </div>

                  <div className={`relative h-full w-full ${terminalVisible ? '' : 'pointer-events-none'}`}>
                    {renderedTerminalProjectIds.map((projectId) => {
                      const isCurrentProject = projectId === activeProjectId;
                      return (
                        <div
                          key={projectId}
                          className={`absolute inset-0 ${isCurrentProject ? 'z-10 opacity-100' : 'pointer-events-none opacity-0'}`}
                          aria-hidden={!isCurrentProject}
                        >
                          <Suspense fallback={<div className="h-full w-full bg-white dark:bg-[#0B1120]" />}>
                            <TerminalPanel
                              className="h-full w-full"
                              onClose={() => setTerminalOpen(false)}
                              activeProjectId={projectId}
                              isOpen={terminalVisible && isCurrentProject}
                            />
                          </Suspense>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="flex w-full max-w-md flex-col items-center rounded-2xl border border-slate-200/80 bg-white/80 px-8 py-10 text-center shadow-sm dark:border-slate-800/70 dark:bg-slate-900/70">
                <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-200/80 bg-slate-100 text-slate-500 dark:border-slate-700/70 dark:bg-slate-800/80 dark:text-slate-300">
                  <FolderKanban size={24} />
                </div>
                <h2 className="mb-2 text-xl font-semibold text-slate-800 dark:text-slate-100">{t('Welcome to FlashRun')}</h2>
                <p className="text-sm leading-6 text-slate-500 dark:text-slate-400">{t('点击左侧 + 号添加你的第一个项目接入空间吧！')}</p>
              </div>
            </div>
          )}
        </div>
      </div>

      <PortPanel
        open={isPortPanelOpen}
        onClose={() => setIsPortPanelOpen(false)}
      />
      <SettingsModal
        open={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />
      <CommandPalette
        open={isPaletteOpen}
        onClose={() => setIsPaletteOpen(false)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onToggleTerminal={toggleTerminalWithFit}
      />
      <AiControlPanel
        open={isAiControlOpen}
        onClose={() => setIsAiControlOpen(false)}
      />
      <ToastContainer />
    </div>
  );
}

export default App;
