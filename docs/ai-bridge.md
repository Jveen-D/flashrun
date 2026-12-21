# FlashRun AI bridge

FlashRun exposes a machine-readable capability descriptor at `public/flashrun-ai-capabilities.json` and the same descriptor at runtime through the Tauri command `ai_get_capabilities`.

The runtime bridge uses stable Tauri invoke names. An adapter can call `ai_discover` to get the workspace graph and listening ports in one call, or call `ai_list_workspace` separately. It can then use the returned `projectId` and `commandId` values with `ai_start_command`, `ai_stop_command`, `ai_stop_all_commands`, and `ai_restart_command`. Commands are selected from the saved workspace and arbitrary shell execution is intentionally unavailable through this bridge.

Port discovery uses `list_listening_ports` for a full machine scan or `inspect_port` for a single port. A port process should be re-checked immediately before calling `terminate_port`, and termination should require explicit user confirmation.

Discovery responses omit command environment values and env-file paths. See `src/utils/aiBridge.ts` for typed frontend wrappers.

Workspace discovery overlays currently managed command sessions, including their FlashRun session PID and running status.
