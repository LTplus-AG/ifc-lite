/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The MCP server's command line runtime, shared by both front doors: the
 * standalone `ifc-lite-mcp` binary (`./cli.ts`) and the `ifc-lite mcp`
 * subcommand in `@ifc-lite/cli`. Each passes its argv and the name it prints
 * in usage and log lines; everything else (flags, transports, the bridge) is
 * the same code, including client installation.
 */

import { bridgeConflict, parseArgs, type CliOptions } from './cli-args.js';
import { startBridgeServer, type HeadlessParts, type RunningBridge } from './bridge/run.js';
import { DEFAULT_BRIDGE_PORT, DEFAULT_BRIDGE_VIEWER_URL } from './bridge/protocol.js';
import { StdioTransport } from './transport/stdio.js';
import { routeConsoleToStderr } from './transport/stdio-console.js';
import { HttpTransport, BearerTokenAuth, AllowAllAuth, type HttpAuthenticator, type SessionFactory } from './transport/http.js';
import { createMCPServer, VERSION } from './index.js';
import { anonymousHttpScope, claudeDesktopConfigPath, loadFiles, serverScope, tokenScopes } from './cli-support.js';
import { buildDefaultToolRegistry } from './tools/index.js';
import { buildDefaultResourceRegistry } from './resources/index.js';
import { buildDefaultPromptRegistry } from './prompts/index.js';
import { isPortUnavailable } from './bridge/loopback-server.js';
import { InMemoryModelRegistry, type Logger } from './context.js';

export interface McpCliIdentity {
  /** How the user invoked us, for usage text: `ifc-lite-mcp` or `ifc-lite mcp`. */
  command: string;
}

export function mcpHelpText({ command }: McpCliIdentity, platform: NodeJS.Platform = process.platform): string {
  return `
  ${command} v${VERSION} — Model Context Protocol server for ifc-lite

  Usage: ${command} [files…] [options]
         ${command} install --client <claude-code|claude-desktop|cursor|vscode>
           Add this server to a client config. See \`${command} install --help\`.

  Over stdio the files are loaded at startup. Over HTTP each session starts
  empty and the agent loads models with model_load.

  Options:
    --read-only             Hide all mutation tools regardless of scope.
                            Models can still be loaded and unloaded, and
                            export and flow-checkpoint tools still write
                            files under the allowed roots (--allow, or the
                            working, temp and model directories without it).
                            With --bridge: hide and refuse the tools the tab
                            LABELS as mutating; the tab enforces the rest.
    --transport <stdio|http>  Default: stdio.
    --port <n>              HTTP port (default 8765).
    --host <h>              HTTP host. Default 127.0.0.1 (loopback). A
                            non-loopback host needs --token, --read-only-token
                            or --insecure.
    --token <t>             Bearer token for HTTP auth (repeatable). Each gets
                            full scope, or the --read-only preset when
                            --read-only is set.
    --read-only-token <t>   Bearer token with the --read-only preset
                            (repeatable).
    --insecure              Allow non-loopback bind without authentication.
                            Required when combining a public --host with no
                            token. NEVER use in production.
                            With --bridge: accept a plain-http origin on a
                            non-loopback host (refused otherwise).
    --bsdd <url>            Override bSDD endpoint.
    --allow <path>          Restrict file-system access to this directory or
                            file (repeatable). Applies to stdio and HTTP.
    --flow-grant <d>=<cap>  Grant one exact Flow secret.read/network.fetch
                            capability to one graph-and-input digest
                            (repeatable). Compute <d> from the reviewed graph
                            with: npx @ifc-lite/cli flow digest <graph>
                            [--input k=v]... (values parse as JSON). Never
                            copy the digest a run_flow refusal reports.
    --bcf-grant <cap>       Let bcf_publication_check read token_env NAME
                            from the environment: secret.read:NAME
                            (repeatable).
    --allow-origin <origin> Permit a browser Origin to read HTTP responses
                            cross-origin (repeatable). Default: none — visited
                            web pages cannot read responses or invoke tools.
                            With --bridge: an extra Origin that may connect.
    --viewer                Auto-open the in-process WebGL viewer at startup.
    --viewer-port <n>       Preferred viewer port (0 = auto).
    --open                  Implies --viewer; also tries to open the URL in
                            the default browser via the OS opener.
    --bridge                Also serve the model open in an ifc-lite browser
                            tab: its tools are added as tab_* once a tab
                            pairs over ws://127.0.0.1. Files and every other
                            tool still work. The agent pairs with the
                            bridge_status tool, which returns the link.
    --bridge-port <n>       Bridge port (default ${DEFAULT_BRIDGE_PORT}; if taken, the next nine
                            ports, then any free one; an explicit port does
                            not fall back; 0 = any free port).
    --bridge-viewer-url <u> Base of the pairing link (default
                            ${DEFAULT_BRIDGE_VIEWER_URL}). Its origin replaces the
                            default in the allowed origins; add
                            --allow-origin ${DEFAULT_BRIDGE_VIEWER_URL} to keep it.
    --channel               With --bridge: also push clicks on agent surfaces
                            into a Claude Code session as channel messages
                            (research preview; start Claude Code with a
                            channel flag naming this server).
    --version, -v           Print version.
    --help, -h              This message.

  Examples:
    ${command} ./model.ifc
    ${command} ./arch.ifc ./struct.ifc
    ${command} ./model.ifc --read-only
    ${command} --transport http --port 8765 --token abc
    ${command} ./model.ifc --bridge

  Claude Desktop config (${claudeDesktopConfigPath(platform)}):
    {
      "mcpServers": {
        "ifc-lite": {
          "command": "npx",
          "args": ["-y", "@ifc-lite/mcp", "/abs/path/to/model.ifc"]
        }
      }
    }
`;
}

/** A running HTTP server, so a caller (a test) can find and stop it. */
export interface RunningHttpCli {
  port: number;
  close(): Promise<void>;
}

/**
 * Parse `argv` and run the server it describes. Resolves once the server is
 * listening (it then keeps the process alive), with a handle for the HTTP
 * transport; usage errors set `process.exitCode` and resolve without
 * starting anything. Load failures reject, for the caller's fatal handler.
 */
export async function runMcpCli(argv: string[], identity: McpCliIdentity): Promise<RunningHttpCli | undefined> {
  if (argv[0] === 'install') {
    const { runInstall } = await import('./install/run.js');
    process.exitCode = runInstall(argv.slice(1), undefined, `${identity.command} install`);
    return undefined;
  }
  const opts = parseArgs(argv);
  const tag = `[${identity.command}]`;
  // `process.exitCode` + return, NOT `process.exit(0)`: writes to a pipe are
  // asynchronous, and `process.exit` does not wait for them.
  if (opts.help) {
    process.stdout.write(mcpHelpText(identity));
    process.exitCode = 0;
    return undefined;
  }
  if (opts.version) {
    process.stdout.write(`${identity.command} ${VERSION}\n`);
    process.exitCode = 0;
    return undefined;
  }
  for (const w of opts.warnings) process.stderr.write(`${tag} warning: ${w}\n`);
  if (opts.errors.length > 0) {
    for (const e of opts.errors) process.stderr.write(`${tag} ${e}\n`);
    process.exitCode = 2;
    return undefined;
  }
  const conflict = bridgeConflict(opts);
  if (conflict) {
    process.stderr.write(`${tag} ${conflict}\n`);
    process.exitCode = 2;
    return undefined;
  }
  if (opts.transport === 'http') return runHttp(opts, tag);
  await runStdio(opts, tag);
  return undefined;
}

/** Server config both transports share; stdio adds the viewer fields. */
function baseConfig(opts: CliOptions) {
  return {
    readOnly: opts.readOnly,
    bsddEndpoint: opts.bsdd,
    allowedPaths: opts.allowedPaths,
    samplingEnabled: false,
    flowGrants: opts.flowGrants,
    bcfPublicationGrants: opts.bcfPublicationGrants,
  };
}

async function runStdio(opts: CliOptions, tag: string): Promise<void> {
  const registry = new InMemoryModelRegistry();
  // Before the first model loads: the engine logs while it works.
  routeConsoleToStderr();
  const config = { ...baseConfig(opts), autoOpenViewer: opts.autoViewer, viewerPort: opts.viewerPort };
  const logger: Logger = {
    log(level, message, data) {
      if (level !== 'debug') process.stderr.write(`${tag} ${level} ${message}${data ? ` ${JSON.stringify(data)}` : ''}\n`);
    },
  };
  const scope = serverScope(opts);
  const log = (line: string): void => { process.stderr.write(`${tag.slice(0, -1)} bridge] ${line}\n`); };
  const bridged = opts.bridge ? await startBridge(opts, {
    registry, scope, config, tools: buildDefaultToolRegistry(),
    resources: buildDefaultResourceRegistry(), prompts: buildDefaultPromptRegistry(),
  }, logger, log, tag) : null;
  if (opts.bridge && !bridged) return;
  try {
    await loadFiles(registry, opts, (line) => process.stderr.write(`${tag} ${line}\n`));
  } catch (err) {
    await bridged?.close();
    throw err;
  }
  const server = bridged?.server ?? createMCPServer({ version: VERSION, registry, scope, config, logger });
  const transport = new StdioTransport();
  await transport.connect(server);
  if (bridged) {
    stopBridgeWithClient(bridged, transport, log);
    if (bridged.bridge.port) {
      const code = bridged.bridge.pairingCode();
      log(`to connect a viewer tab open ${bridged.bridge.pairingUrl(code)} or enter the one-time code ${code}.`);
    } else {
      log('the agent pairs a browser tab with bridge_status, which returns the link.');
    }
  } else {
    transport.onClose((reason) => {
      if (reason !== 'stdout-error') return;
      process.exitCode = 0;
      setTimeout(() => process.exit(0), 1000).unref();
    });
  }
  process.stderr.write(`${tag} ready on stdio (read-only=${opts.readOnly})\n`);

  if (opts.autoViewer && registry.count() > 0) {
    try {
      // Explicit CLI flags (--viewer / --viewer-port) always win, so pass
      // them as the override rather than relying on `server.config` — see
      // `MCPServer.maybeAutoOpenViewer`'s precedence rule.
      const state = await server.maybeAutoOpenViewer({ autoOpen: opts.autoViewer, port: opts.viewerPort });
      if (!state) throw new Error('viewer did not open');
      process.stderr.write(`${tag} viewer ready at ${state.url}\n`);
      if (opts.openBrowser) {
        const cmd = process.platform === 'darwin' ? 'open'
          : process.platform === 'win32' ? 'start'
          : 'xdg-open';
        try {
          const { spawn } = await import('node:child_process');
          const child = spawn(cmd, [state.url], { detached: true, stdio: 'ignore' });
          // A missing opener (no xdg-open) is reported asynchronously; without a
          // listener it would crash the MCP session.
          child.on('error', (err) => process.stderr.write(`${tag} could not auto-open browser: ${err.message}\n`));
          child.unref();
        } catch (err) {
          process.stderr.write(`${tag} could not auto-open browser: ${(err as Error).message}\n`);
        }
      }
    } catch (err) {
      process.stderr.write(`${tag} viewer auto-open failed: ${(err as Error).message}\n`);
    }
  } else if (registry.count() > 0) {
    process.stderr.write(`${tag} viewer is opt-in. Tell the agent to call \`viewer_ask\` and then \`viewer_open\`, or restart with --viewer to auto-open.\n`);
  }
}

async function runHttp(opts: CliOptions, tag: string): Promise<RunningHttpCli | undefined> {
  // Loopback unless the operator explicitly opts in to a public bind.
  // Combining a public bind with no token requires --insecure so the
  // security tradeoff is a deliberate keystroke, not an accidental
  // copy-paste from a tutorial.
  const host = opts.host ?? '127.0.0.1';
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  const tokens = tokenScopes(opts);
  if (!isLoopback && tokens.size === 0 && !opts.insecure) {
    process.stderr.write(`${tag} refusing to bind ${host} without a token. Pass --token <bearer>, --read-only-token <bearer> or --insecure to override.\n`);
    process.exitCode = 1;
    return undefined;
  }
  // Files are not preloaded over HTTP. Every session has its own registry
  // so sessions never share edits, and preloading would mean one full parse
  // and one resident copy per session, which any client could multiply by
  // opening sessions. Warn rather than refuse, so configs written for the
  // old behaviour (files silently ignored) keep starting.
  if (opts.files.length > 0) {
    process.stderr.write(
      // The count, not the values: a mistyped flag (`--tokn secret`) leaves
      // its value here as a positional, and it must not land in a log.
      `${tag} warning: --transport http does not preload files (${opts.files.length} file argument(s) ignored): each session starts empty and the agent ` +
      'loads a model with model_load. Drop the file arguments, and pass --allow <dir> to bound what it can load.\n',
    );
  }
  if (!opts.allowedPaths?.length) {
    process.stderr.write(
      `${tag} warning: no --allow, so model_load (read scope) can open IFC files, and tools can write files, under the working ` +
      'directory, the temp directory and loaded models\' directories. Pass --allow <dir> to narrow that.\n',
    );
  }
  const sessionFactory: SessionFactory = {
    build(scopeForSession, sessionId) {
      return createMCPServer({
        version: VERSION,
        // Each HTTP session gets a fresh registry so mutations don't leak.
        registry: new InMemoryModelRegistry(),
        scope: scopeForSession,
        // Keys per-session state (layer workspaces) and its disposal (#1030).
        sessionId,
        config: baseConfig(opts),
      });
    },
  };
  const auth: HttpAuthenticator = tokens.size > 0
    ? new BearerTokenAuth(tokens)
    : new AllowAllAuth(anonymousHttpScope(opts));
  const transport = new HttpTransport({
    port: opts.port,
    host,
    authenticator: auth,
    sessionFactory,
    allowedOrigins: opts.allowedOrigins,
  });
  await transport.listen();
  const port = transport.port() ?? opts.port;
  process.stderr.write(
    `${tag} listening on http://${host}:${port}` +
    (tokens.size === 0 ? ' (no auth — loopback only unless --insecure)' : ` (${tokens.size} token${tokens.size === 1 ? '' : 's'})`) +
    '\n',
  );
  if (tokens.size === 0 && !isLoopback) {
    // MCP 2026-07-28 has no sessions: every anonymous caller is one principal.
    process.stderr.write(`${tag} warning: without a token, every MCP 2026-07-28 client shares one server (loaded models, layer drafts, the viewer and review state). Pass --token to separate them.\n`);
  }
  return { port, close: () => transport.close() };
}

/** Longest a --bridge shutdown may take, whatever stdout does. */
const SHUTDOWN_DEADLINE_MS = 2000;

async function startBridge(opts: CliOptions, headless: HeadlessParts, logger: Logger, log: (line: string) => void, tag: string): Promise<RunningBridge | null> {
  // An explicit --bridge-port is a promise to the user: bound at start, no
  // fallback, so a taken one fails here as it always did. Only the default
  // waits for bridge_status and falls back.
  const explicitPort = opts.bridgePort !== undefined;
  try {
    return await startBridgeServer({
      version: VERSION,
      port: opts.bridgePort ?? DEFAULT_BRIDGE_PORT,
      portFallback: !explicitPort,
      lazy: !explicitPort,
      headless,
      readOnly: opts.readOnly,
      channel: opts.channel,
      viewerUrl: opts.bridgeViewerUrl,
      extraOrigins: opts.allowedOrigins,
      allowInsecureOrigins: opts.insecure,
      log,
      logger,
    });
  } catch (err) {
    const why = explicitPort && isPortUnavailable(err)
      ? `port ${opts.bridgePort} on 127.0.0.1 is in use or reserved (another bridge running?). Pass another --bridge-port, or drop it to let the bridge pick a free one.`
      : (err as Error).message;
    process.stderr.write(`${tag} cannot start the bridge: ${why}\n`);
    process.exitCode = 1;
    return null;
  }
}

/**
 * The bridge's listener keeps the process alive, so every way the MCP client
 * can go away (or a signal) closes it and frees the port.
 */
function stopBridgeWithClient(running: RunningBridge, transport: StdioTransport, log: (line: string) => void): void {
  let stopping = false;
  const stop = (why: string, exitCode: number): void => {
    if (stopping) return;
    stopping = true;
    log(`stopping: ${why}`);
    process.exitCode = exitCode;
    // Armed FIRST, so exit is bounded even if the flush below never completes
    // (a peer that stopped reading leaves stdout full and its callback pending).
    setTimeout(() => process.exit(exitCode), SHUTDOWN_DEADLINE_MS).unref();
    // Normal case: bridge first, so the `shutting-down` answers to pending
    // calls are written and flushed before the transport closes.
    void running.close()
      .then(() => new Promise<void>((resolve) => setImmediate(resolve)))
      .then(() => new Promise<void>((resolve) => process.stdout.write('', () => resolve())))
      .finally(() => {
        transport.close();
        process.stdin.destroy();
      });
  };
  transport.onClose((reason) => { if (reason === 'stdout-error') stop('stdout closed by the MCP client', 0); });
  process.stdin.once('end', () => stop('stdin ended', 0));
  process.stdin.once('close', () => stop('stdin closed', 0));
  process.stdin.once('error', (err) => stop(`stdin error: ${err.message}`, 1));
  process.once('SIGINT', () => stop('SIGINT', 130));
  process.once('SIGTERM', () => stop('SIGTERM', 143));
}
