import { useEffect, useMemo, useState } from 'react';
import { Bot, Check, Copy, Play, RefreshCw, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../store';
import { useCommandRunner } from '../hooks/useCommandRunner';
import { discoverAiWorkspace, getAiCapabilities, type AiListeningPort } from '../utils/aiBridge';
import { toast } from '../utils/toast';

interface AiControlPanelProps {
  open: boolean;
  onClose: () => void;
}

/**
 * A small, human-readable control surface for AI-assisted workflows.
 *
 * The JSON document is intentionally generated from the same Zustand state
 * used by the rest of the application. This gives an AI client a stable
 * discovery payload without coupling the UI to a particular model provider.
 */
export function AiControlPanel({ open, onClose }: AiControlPanelProps) {
  const { t } = useTranslation();
  const projects = useStore((state) => state.projects);
  const { runCommand, stopCommand, restartCommand, stopAllCommands } = useCommandRunner();
  const [copied, setCopied] = useState(false);
  const [listeningPorts, setListeningPorts] = useState<AiListeningPort[]>([]);
  const [bridgeStatus, setBridgeStatus] = useState<'checking' | 'ready' | 'unavailable'>('checking');

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    setBridgeStatus('checking');
    void getAiCapabilities()
      .then(() => {
        if (active) setBridgeStatus('ready');
      })
      .catch(() => {
        if (active) setBridgeStatus('unavailable');
      });
    void discoverAiWorkspace()
      .then((snapshot) => {
        if (active) setListeningPorts(snapshot.listeningPorts);
      })
      .catch(() => {
        if (active) setListeningPorts([]);
      });
    return () => {
      active = false;
    };
  }, [open]);

  const manifest = useMemo(() => ({
    schemaVersion: 1,
    app: 'FlashRun',
    generatedAt: new Date().toISOString(),
    capabilities: ['list_projects', 'start_command', 'stop_command', 'stop_all_commands', 'restart_command', 'list_listening_ports', 'inspect_port'],
    listeningPorts,
    projects: projects.map((project) => ({
      id: project.id,
      name: project.name,
      path: project.path,
      manager: project.manager,
      commands: project.commands.map((command) => ({
        id: command.id,
        label: command.label,
        command: command.cmd,
        cwd: command.cwd ?? null,
        status: command.status,
        pid: command.pid,
        isDefault: command.isDefault,
      })),
    })),
  }), [listeningPorts, projects]);

  if (!open) {
    return null;
  }

  const copyManifest = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(manifest, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
      toast.success(t('AI 清单已复制到剪贴板。'));
    } catch (error) {
      toast.error(t('复制 AI 清单失败：{{error}}', { error: String(error) }));
    }
  };

  const runAction = async (action: () => Promise<unknown>, errorKey: string) => {
    try {
      await action();
    } catch (error) {
      toast.error(t(errorKey, { error: String(error) }));
    }
  };

  return (
    <div
      className="fixed inset-0 z-[105] flex items-start justify-end bg-black/25 px-4 pt-16 backdrop-blur-[1px] dark:bg-black/45"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="flex max-h-[calc(100vh-5rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-2xl dark:border-slate-700/80 dark:bg-slate-900"
        role="dialog"
        aria-modal="true"
        aria-label={t('AI 控制')}
      >
        <header className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-100 text-violet-600 dark:bg-violet-500/15 dark:text-violet-300">
              <Bot size={19} />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{t('AI 控制')}</h2>
              <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{t('快速发现项目、命令和当前运行状态')}</span>
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                  bridgeStatus === 'ready'
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                    : bridgeStatus === 'unavailable'
                      ? 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                      : 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                }`}>
                  {bridgeStatus === 'ready' ? t('AI 桥接已就绪') : bridgeStatus === 'unavailable' ? t('AI 桥接不可用') : t('正在检测 AI 桥接')}
                </span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            title={t('关闭')}
          >
            <X size={16} />
          </button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-200/80 bg-violet-50/70 px-4 py-3 dark:border-violet-500/25 dark:bg-violet-500/10">
            <div>
              <div className="text-sm font-medium text-violet-900 dark:text-violet-100">{t('AI 发现清单')}</div>
              <p className="mt-1 text-xs leading-5 text-violet-700/80 dark:text-violet-200/75">{t('复制结构化 JSON，让 AI 快速了解工作区并选择启动、停止或重启操作。')}</p>
            </div>
            <button
              type="button"
              onClick={() => void copyManifest()}
              className="flex shrink-0 items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-violet-500"
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? t('已复制') : t('复制 AI 清单')}
            </button>
          </div>

          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400 dark:text-slate-500">{t('运行控制')}</div>
            <button
              type="button"
              onClick={() => void runAction(stopAllCommands, '停止进程失败：{{error}}')}
              className="rounded-md px-2 py-1 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10"
            >
              {t('停止全部')}
            </button>
          </div>

          {projects.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">{t('暂无项目')}</div>
          ) : (
            <div className="space-y-3">
              {projects.map((project) => (
                <div key={project.id} className="rounded-xl border border-slate-200/90 bg-slate-50/70 p-3 dark:border-slate-700/70 dark:bg-slate-950/40">
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{project.name}</div>
                      <div className="truncate font-mono text-[10px] text-slate-400 dark:text-slate-500" title={project.path}>{project.path}</div>
                    </div>
                    <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-500 dark:bg-slate-800 dark:text-slate-400">{project.manager}</span>
                  </div>
                  <div className="space-y-1.5">
                    {project.commands.map((command) => {
                      const running = command.status === 'running';
                      return (
                        <div key={command.id} className="flex items-center gap-2 rounded-lg bg-white/75 px-2.5 py-2 dark:bg-slate-900/70">
                          <span className={`h-2 w-2 shrink-0 rounded-full ${running ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-700'}`} />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-medium text-slate-700 dark:text-slate-200">{command.label}</div>
                            <div className="truncate font-mono text-[10px] text-slate-400 dark:text-slate-500">{command.cmd}</div>
                          </div>
                          {running ? (
                            <>
                              <button type="button" onClick={() => void runAction(() => restartCommand(project.id, command.id), '重启进程失败：{{error}}')} className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-blue-50 hover:text-blue-600 dark:hover:bg-blue-500/10 dark:hover:text-blue-400" title={t('重启')}>
                                <RefreshCw size={13} />
                              </button>
                              <button type="button" onClick={() => void runAction(() => stopCommand(project.id, command.id), '停止进程失败：{{error}}')} className="flex h-7 w-7 items-center justify-center rounded-md text-rose-500 transition-colors hover:bg-rose-50 dark:hover:bg-rose-500/10" title={t('停止')}>
                                <Square size={12} className="fill-current" />
                              </button>
                            </>
                          ) : (
                            <button type="button" onClick={() => void runAction(() => runCommand(project.id, command.id), '运行命令失败：{{error}}')} className="flex h-7 w-7 items-center justify-center rounded-md text-emerald-600 transition-colors hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-500/10" title={t('运行')}>
                              <Play size={12} className="fill-current" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          <details className="rounded-xl border border-slate-200/90 dark:border-slate-700/70">
            <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300">{t('查看 AI 清单 JSON')}</summary>
            <pre className="max-h-48 overflow-auto border-t border-slate-200/80 bg-slate-950 px-3 py-3 font-mono text-[10px] leading-5 text-emerald-300 dark:border-slate-800">{JSON.stringify(manifest, null, 2)}</pre>
          </details>
        </div>
      </section>
    </div>
  );
}
