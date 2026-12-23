import { ExecutionProfile, tr } from "@reator-llm-local/shared";

/** Where one llama-server listens and which model it serves. */
export interface LaunchTarget {
  modelFile: string;
  /** The model's id in the Reator; the name agents and the Teste de modelo use. */
  alias: string;
  port: number;
}

/** Context used when the GGUF doesn't say its maximum. */
export const DEFAULT_CONTEXT = 8192;

/**
 * The profile used without the Assistente de memória: everything on the GPU, the model's own
 * maximum context (ADR-0017; the Reator never limits it unless the user picks a limit).
 */
export function defaultProfile(maxContext: number | null): ExecutionProfile {
  return {
    gpuLayers: "all",
    cpuMoeLayers: 0,
    contextSize: Math.max(512, maxContext ?? DEFAULT_CONTEXT),
    kvCache: "f16",
  };
}

/**
 * The llama-server arguments of a Perfil de execução (ADR-0014). Only options confirmed in the
 * `--help` of the llama.cpp the Reator runs, and always the same fixed ones, so what runs is
 * exactly what was estimated:
 * - `--fit off`: llama.cpp would otherwise move layers around on its own.
 * - `-c`: the default (0) is the model's maximum context.
 * - `-np 1`: the default (auto) may open several slots, each with its own KV cache.
 * - `--host 127.0.0.1`: never reachable from the network.
 * Never `--mlock` (locks RAM, needs privileges on Windows), never `-ot` (free-form regex).
 */
export function buildLlamaServerArgs(profile: ExecutionProfile, target: LaunchTarget): string[] {
  const p = ExecutionProfile.parse(profile);
  if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
    throw new Error(tr(`Porta inválida: ${target.port}`, `Invalid port: ${target.port}`));
  }
  const args = [
    "-m",
    target.modelFile,
    "--host",
    "127.0.0.1",
    "--port",
    String(target.port),
    "-a",
    target.alias,
    "--fit",
    "off",
    "-c",
    String(p.contextSize),
    "-np",
    "1",
    "-ngl",
    String(p.gpuLayers),
  ];
  if (p.cpuMoeLayers > 0) args.push("--n-cpu-moe", String(p.cpuMoeLayers));
  // A quantized V cache needs flash attention: ask for it instead of trusting "auto".
  if (p.kvCache === "q8_0") args.push("-ctk", "q8_0", "-ctv", "q8_0", "-fa", "on");
  return args;
}

/**
 * The command as the user can paste it in this system's terminal (quoted where needed):
 * PowerShell on Windows (`& "exe" …`), a POSIX shell on Linux and macOS (single quotes).
 */
export function formatCommand(
  exe: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    const q = (s: string) => (/^[\w.:\\/=-]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`);
    return [`& ${`"${exe}"`}`, ...args.map(q)].join(" ");
  }
  // Inside single quotes nothing is special; a quote itself becomes '\''.
  const q = (s: string) => (/^[\w.:/=@%+,-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);
  return [exe, ...args].map(q).join(" ");
}
