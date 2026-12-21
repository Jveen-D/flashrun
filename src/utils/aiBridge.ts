import { invoke } from '@tauri-apps/api/core';

export interface AiWorkspaceCommand {
  id: string;
  label: string;
  cmd: string;
  status?: 'idle' | 'running';
  pid?: number | null;
  isDefault?: boolean;
  cwd?: string;
  env?: Record<string, string>;
  envFile?: string;
}

export interface AiWorkspaceProject {
  id: string;
  name: string;
  path: string;
  manager: string;
  commands: AiWorkspaceCommand[];
}

export interface AiWorkspaceSnapshot {
  projects: AiWorkspaceProject[];
  launchGroups: Array<{ id: string; name: string; items: Array<{ projectId: string; commandId: string }> }>;
  activeProjectId: string | null;
}

export interface AiCapabilities {
  name: string;
  version: string;
  transport: 'tauri.invoke';
  safety: {
    commands_are_selected_by_project_id_and_command_id: boolean;
    arbitrary_shell_execution: boolean;
    port_termination_requires_explicit_confirmation_in_ui: boolean;
  };
  tools: Array<{ name: string; description: string }>;
}

/** Machine-readable discovery entry point for an AI adapter or local assistant. */
export function getAiCapabilities() {
  return invoke<AiCapabilities>('ai_get_capabilities');
}

/** Returns the saved FlashRun workspace graph using stable project and command IDs. */
export function listAiWorkspace() {
  return invoke<AiWorkspaceSnapshot>('ai_list_workspace');
}

export interface AiDiscoverySnapshot extends AiWorkspaceSnapshot {
  listeningPorts: AiListeningPort[];
  portScanError?: string | null;
}

/** One-call discovery for assistants that need both projects and ports. */
export function discoverAiWorkspace() {
  return invoke<AiDiscoverySnapshot>('ai_discover');
}

export function startAiCommand(projectId: string, commandId: string) {
  return invoke<number>('ai_start_command', { projectId, commandId });
}

export function stopAiCommand(pid: number) {
  return invoke<void>('ai_stop_command', { pid });
}

export function stopAllAiCommands() {
  return invoke<void>('ai_stop_all_commands');
}

export function restartAiCommand(projectId: string, commandId: string, currentPid?: number | null) {
  return invoke<number>('ai_restart_command', {
    projectId,
    commandId,
    ...(currentPid ? { currentPid } : {}),
  });
}

export function inspectAiPort(port: number, protocol: 'tcp' | 'udp' = 'tcp') {
  return invoke<Array<{ pid: number; name: string }>>('inspect_port', { port, protocol });
}

export interface AiListeningPort {
  port: number;
  protocol: 'tcp' | 'udp';
  processes: Array<{ pid: number; name: string }>;
}

export function listAiListeningPorts() {
  return invoke<AiListeningPort[]>('list_listening_ports');
}
