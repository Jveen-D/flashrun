import React from 'react';
import { CircleStop, LoaderCircle, RefreshCw, Server, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { confirm } from '@tauri-apps/plugin-dialog';
import { useTranslation } from 'react-i18next';
import { toast } from '../utils/toast';
import { commandOutputKey } from '../utils/terminal';
import { useStore } from '../store';

type PortProtocol = 'all' | 'tcp' | 'udp';

interface PortProcess {
  pid: number;
  name: string;
}

interface PortRow {
  port: number;
  protocol: Exclude<PortProtocol, 'all'>;
  processes: PortProcess[];
}

interface PortPanelProps {
  open: boolean;
  onClose: () => void;
}

interface PortOwner {
  projectName: string;
  commandLabel: string;
}

const COMMON_PORTS = [
  3000, 3001, 4173, 4200, 5000, 5173, 5174, 5432, 6379, 8000, 8080, 8081, 8888, 9000, 9229,
];

function parsePortInput(value: string): number[] {
  const ports = new Set<number>();
  for (const token of value.split(/[,\s]+/)) {
    if (!token) continue;
    const [rawStart, rawEnd] = token.split('-', 2);
    const start = Number(rawStart);
    const end = rawEnd === undefined ? start : Number(rawEnd);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end > 65535 || start > end) continue;
    for (let port = start; port <= end && ports.size < 256; port += 1) ports.add(port);
    if (ports.size >= 256) break;
  }
  return [...ports].sort((a, b) => a - b);
}

async function inspectPorts(ports: number[], protocol: PortProtocol): Promise<PortRow[]> {
  const protocols: Array<'tcp' | 'udp'> = protocol === 'all' ? ['tcp', 'udp'] : [protocol];
  const results = await Promise.all(protocols.flatMap((nextProtocol) => ports.map(async (port) => {
    try {
      const processes = await invoke<PortProcess[]>('inspect_port', { port, protocol: nextProtocol });
      return processes.length ? { port, protocol: nextProtocol, processes } : null;
    } catch (error) {
      console.warn(`Failed to inspect ${nextProtocol}/${port}`, error);
      return null;
    }
  })));
  return results.filter((row): row is PortRow => row !== null);
}

export const PortPanel: React.FC<PortPanelProps> = ({ open, onClose }) => {
  const { t } = useTranslation();
  const projects = useStore((state) => state.projects);
  const commandRuntimeByKey = useStore((state) => state.commandRuntimeByKey);
  const [portInput, setPortInput] = React.useState('');
  const [protocol, setProtocol] = React.useState<PortProtocol>('all');
  const [rows, setRows] = React.useState<PortRow[]>([]);
  const [isScanning, setIsScanning] = React.useState(false);
  const [lastScannedAt, setLastScannedAt] = React.useState<number | null>(null);
  const [stoppingKey, setStoppingKey] = React.useState<string | null>(null);
  const [allowUnknownRelease, setAllowUnknownRelease] = React.useState(false);

  const ownersByPort = React.useMemo(() => {
    const owners = new Map<number, PortOwner[]>();
    for (const project of projects) {
      for (const command of project.commands) {
        const runtime = commandRuntimeByKey[commandOutputKey(project.id, command.id)];
        for (const detectedUrl of runtime?.detectedUrls ?? []) {
          try {
            const url = new URL(detectedUrl);
            const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
            if (!Number.isInteger(port)) continue;
            const current = owners.get(port) ?? [];
            if (!current.some((owner) => owner.projectName === project.name && owner.commandLabel === command.label)) {
              current.push({ projectName: project.name, commandLabel: command.label });
              owners.set(port, current);
            }
          } catch {
            // Ignore malformed URLs emitted by a process.
          }
        }
      }
    }
    return owners;
  }, [commandRuntimeByKey, projects]);

  const scan = React.useCallback(async (ports = parsePortInput(portInput), nextProtocol = protocol) => {
    setIsScanning(true);
    try {
      if (ports.length) {
        setRows(await inspectPorts(ports, nextProtocol));
      } else {
        const discovered = await invoke<PortRow[]>('list_listening_ports');
        setRows(nextProtocol === 'all' ? discovered : discovered.filter((row) => row.protocol === nextProtocol));
      }
      setLastScannedAt(Date.now());
    } catch (error) {
      toast.error(t('端口扫描失败：{{error}}', { error: String(error) }));
    } finally {
      setIsScanning(false);
    }
  }, [portInput, protocol, t]);

  React.useEffect(() => {
    if (open) void scan();
  }, [open]);

  const stopPort = async (row: PortRow) => {
    const processList = row.processes.map((process) => `${process.name} (PID ${process.pid})`).join('\n');
    const approved = await confirm(
      t('{{protocol}} {{port}}\n{{processes}}\n\n终止这些进程？未保存的工作可能丢失。', {
        protocol: row.protocol.toUpperCase(),
        port: row.port,
        processes: processList,
      }),
      { title: t('释放端口'), kind: 'warning' },
    );
    if (!approved) return;

    const key = `${row.protocol}:${row.port}`;
    setStoppingKey(key);
    try {
      const result = await invoke<{ port: number; killedPids: number[] }>('terminate_port', {
        port: row.port,
        protocol: row.protocol,
        expected: row.processes,
      });
      toast.success(t('端口 {{port}} 已终止 {{count}} 个进程。', {
        port: result.port,
        count: result.killedPids.length,
      }));
      setRows((current) => current.filter((item) => item !== row));
    } catch (error) {
      toast.error(t('终止端口失败：{{error}}', { error: String(error) }));
    } finally {
      setStoppingKey(null);
    }
  };

  if (!open) return null;

  const processCount = rows.reduce((total, row) => total + row.processes.length, 0);

  return (
    <div
      className="fixed inset-0 z-[105] flex items-start justify-end bg-black/30 p-4 pt-16 backdrop-blur-[1px] dark:bg-black/55"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="flex max-h-[calc(100vh-5rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white/95 shadow-2xl dark:border-slate-700/80 dark:bg-slate-900/95" role="dialog" aria-modal="true" aria-label={t('端口面板')}>
        <header className="flex items-center justify-between border-b border-slate-200/80 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Server size={17} className="text-blue-500" />
            <div>
              <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">{t('端口面板')}</h2>
              <p className="text-[11px] text-slate-400">{t('探测机器正在监听的端口，并按需释放占用进程。')}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200" title={t('关闭')}>
            <X size={15} />
          </button>
        </header>

        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200/80 px-4 py-3 dark:border-slate-800">
          <select value={protocol} onChange={(event) => setProtocol(event.target.value as PortProtocol)} className="h-8 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
            <option value="all">{t('全部')}</option>
            <option value="tcp">TCP</option>
            <option value="udp">UDP</option>
          </select>
          <input
            value={portInput}
            onChange={(event) => setPortInput(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') void scan(); }}
            placeholder={t('留空扫描全部监听端口，或输入 3000,5173,8000-8010')}
            className="h-8 min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2.5 font-mono text-xs text-slate-700 outline-none focus:border-blue-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          />
          <button type="button" onClick={() => void scan()} disabled={isScanning} className="flex h-8 items-center gap-1.5 rounded-md bg-blue-600 px-3 text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-wait disabled:opacity-60">
            {isScanning ? <LoaderCircle size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            {t('扫描')}
          </button>
          <button type="button" onClick={() => { setPortInput(COMMON_PORTS.join(',')); void scan(COMMON_PORTS); }} disabled={isScanning} className="h-8 rounded-md border border-slate-200 px-2.5 text-xs text-slate-600 hover:border-blue-300 hover:text-blue-600 disabled:opacity-60 dark:border-slate-700 dark:text-slate-300 dark:hover:border-blue-500/50 dark:hover:text-blue-400">
            {t('常用端口')}
          </button>
          <label className="flex h-8 items-center gap-1.5 rounded-md border border-amber-200/80 bg-amber-50/70 px-2 text-[11px] text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200">
            <input type="checkbox" checked={allowUnknownRelease} onChange={(event) => setAllowUnknownRelease(event.target.checked)} />
            {t('允许释放未关联进程')}
          </label>
        </div>

        <div className="flex items-center justify-between px-4 py-2 text-[11px] text-slate-400">
          <span>{rows.length ? t('发现 {{count}} 个监听端口，共 {{processes}} 个进程。', { count: rows.length, processes: processCount }) : t('未发现监听端口。')}</span>
          {lastScannedAt && <span>{new Date(lastScannedAt).toLocaleTimeString()}</span>}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          {rows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 py-12 text-center text-sm text-slate-400 dark:border-slate-700">{isScanning ? t('正在扫描端口…') : t('未发现监听端口')}</div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-slate-200/90 dark:border-slate-700/80">
              {rows.map((row) => {
                const key = `${row.protocol}:${row.port}`;
                const owners = ownersByPort.get(row.port) ?? [];
                const isAssociated = owners.length > 0;
                return (
                  <div key={key} className="flex items-center gap-3 border-b border-slate-100 px-3 py-2.5 last:border-b-0 dark:border-slate-800">
                    <div className="w-20 shrink-0">
                      <div className="font-mono text-sm font-semibold text-slate-700 dark:text-slate-200">{row.port}</div>
                      <div className="mt-0.5 text-[10px] uppercase text-slate-400">{row.protocol}</div>
                    </div>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className={`mb-1 flex items-center gap-1 text-[11px] font-medium ${isAssociated ? 'text-emerald-600 dark:text-emerald-300' : 'text-amber-600 dark:text-amber-300'}`}>
                        <span>{isAssociated ? t('FlashRun 项目服务') : t('未关联项目')}</span>
                        {!isAssociated && <span className="font-normal text-amber-500/80">· {t('建议先不要释放此进程')}</span>}
                      </div>
                      {owners.map((owner) => <div key={`${owner.projectName}:${owner.commandLabel}`} className="truncate text-[11px] text-slate-500 dark:text-slate-400">{owner.projectName} / {owner.commandLabel}</div>)}
                      {row.processes.map((process) => <div key={process.pid} className="truncate text-xs text-slate-600 dark:text-slate-300">{process.name} <span className="font-mono text-[10px] text-slate-400">PID {process.pid}</span></div>)}
                    </div>
                    {isAssociated || allowUnknownRelease ? (
                      <button type="button" onClick={() => void stopPort(row)} disabled={stoppingKey === key} className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-rose-200 px-2 text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:cursor-wait disabled:opacity-60 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/10" title={t('释放端口')}>
                        {stoppingKey === key ? <LoaderCircle size={12} className="animate-spin" /> : <CircleStop size={12} />}
                        {t('释放')}
                      </button>
                    ) : (
                      <span className="shrink-0 rounded-md border border-slate-200 px-2 py-1 text-[11px] text-slate-400 dark:border-slate-700 dark:text-slate-500">{t('仅查看')}</span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

