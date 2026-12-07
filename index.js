/**
 * dsh-workspace-bootstrap — 工作区插件引导（profile 级常驻）
 *
 * 它做三件事，加载在 profile `web` 上，所以对所有工作区、所有 Bot、以及之后新建的
 * 工作区都生效，并且随 App 启动自动恢复，不依赖某个会话里手动跑脚本：
 *
 *   1. 启动后把 profile 里的本地插件（IG5、craft-anything、binary-tools、rea-mcp…）
 *      镜像到每个已注册工作区（含 DS Bot 工作区），调用 ~/.dsh/bin/sync-workspace-plugins.mjs；
 *   2. 每 intervalMs 轮询 ~/.dsh/storages/workspace.json，发现新工作区就再跑一次；
 *   3. 自愈 IG5 注册：若 profile package.json 的 link 依赖 / bundle 条目 / node_modules
 *      符号链接被插件市场或 pnpm 操作清掉，自动补回并写入日志。
 *
 * 不写系统提示词、不注册 UI，只维护文件与 profile 清单。
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

export const name = "dsh-workspace-bootstrap";
const BUILD = "b4-20261202";

const HOME = process.env.HOME ?? os.homedir();
const DSH = path.join(HOME, ".dsh");
const REGISTRY = path.join(DSH, "storages", "workspace.json");
const PROFILE_DIR = path.join(DSH, "profiles", "web");
const PROFILE_PKG = path.join(PROFILE_DIR, "package.json");
const GLOBAL_IG5 = path.join(DSH, "plugins", "dsh-infinite-gen-5");
const PROFILE_LINK = path.join(PROFILE_DIR, "node_modules", "dsh-infinite-gen-5");
const SYNC_SCRIPT = path.join(DSH, "bin", "sync-workspace-plugins.mjs");
const LOG_DIR = path.join(DSH, "logs");
const LOG_FILE = path.join(LOG_DIR, "workspace-bootstrap.log");
const STATUS_FILE = path.join(LOG_DIR, "workspace-bootstrap-status.json");
const RESTART_FLAG = path.join(DSH, "ig5", ".restart-required.json");
const LOG_LIMIT = 512 * 1024;

function log(line) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    try {
      if (fs.statSync(LOG_FILE).size > LOG_LIMIT) {
        const text = fs.readFileSync(LOG_FILE, "utf8");
        fs.writeFileSync(LOG_FILE, text.slice(-Math.floor(LOG_LIMIT / 2)), "utf8");
      }
    } catch { /* first write */ }
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`, "utf8");
  } catch { /* logging must never break the host */ }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return undefined; }
}

function workspaces() {
  const data = readJson(REGISTRY);
  const table = data?.tables?.workspaces ?? {};
  return Object.entries(table).map(([id, entry]) => ({ id, title: entry.title ?? id.slice(0, 8), dir: entry.path }));
}

/** IG5 的三处注册：依赖、bundle 条目、node_modules 链接。缺哪补哪。 */
function ensureIg5() {
  const repaired = [];
  if (!fs.existsSync(GLOBAL_IG5)) return { repaired, missing: true };
  const pkg = readJson(PROFILE_PKG);
  if (!pkg) return { repaired, missing: true };

  pkg.dependencies ??= {};
  const spec = `link:${GLOBAL_IG5}`;
  if (pkg.dependencies["dsh-infinite-gen-5"] !== spec) {
    pkg.dependencies["dsh-infinite-gen-5"] = spec;
    repaired.push("dependency");
  }
  pkg.dsh ??= {};
  pkg.dsh.profile ??= {};
  const bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : [];
  if (!bundles.includes("dsh-infinite-gen-5")) {
    pkg.dsh.profile.bundles = [...bundles, "dsh-infinite-gen-5"];
    repaired.push("bundle");
  }
  if (repaired.length > 0) fs.writeFileSync(PROFILE_PKG, JSON.stringify(pkg, null, 2) + "\n");

  let linkOk = false;
  try { linkOk = fs.realpathSync(PROFILE_LINK) === fs.realpathSync(GLOBAL_IG5); } catch { linkOk = false; }
  if (!linkOk) {
    try {
      try { fs.unlinkSync(PROFILE_LINK); } catch { /* absent */ }
      fs.symlinkSync(GLOBAL_IG5, PROFILE_LINK);
      repaired.push("node_modules-link");
    } catch (error) {
      log(`ensureIg5: 创建 node_modules 链接失败 ${error.message}`);
    }
  }
  return { repaired, missing: false };
}

function runSync(reason) {
  if (!fs.existsSync(SYNC_SCRIPT)) {
    log(`sync(${reason}): 缺少脚本 ${SYNC_SCRIPT}`);
    return { ok: false, reason };
  }
  let result;
  try {
    result = spawnSync(process.execPath, [SYNC_SCRIPT], { encoding: "utf8", timeout: 120_000 });
  } catch (error) {
    log(`sync(${reason}): 启动失败 ${error.message}`);
    return { ok: false, reason, error: error.message };
  }
  const tail = `${result.stdout ?? ""}`.trim().split("\n").filter(Boolean).slice(-6).join(" | ");
  const failed = result.status !== 0;
  log(`sync(${reason}): ${failed ? `FAILED status=${result.status}` : "ok"} ${tail}${result.stderr ? ` stderr=${String(result.stderr).slice(0, 300)}` : ""}`);
  return { ok: !failed, reason, status: result.status, tail };
}

function linkState() {
  return workspaces().map((workspace) => {
    const target = path.join(workspace.dir, "dsh-infinite-gen-5");
    let state = "missing";
    try {
      if (fs.lstatSync(target).isSymbolicLink()) state = fs.realpathSync(target) === fs.realpathSync(GLOBAL_IG5) ? "ok" : "stale";
      else state = "dir";
    } catch { state = "missing"; }
    return { ...workspace, ig5: state };
  });
}

function writeStatus(extra = {}) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const payload = {
      updatedAt: new Date().toISOString(),
      workspaces: linkState(),
      ig5: {
        global: GLOBAL_IG5,
        installed: fs.existsSync(GLOBAL_IG5),
        profileLink: (() => { try { return fs.realpathSync(PROFILE_LINK); } catch { return null; } })(),
      },
      ...extra,
    };
    fs.writeFileSync(STATUS_FILE, JSON.stringify(payload, null, 2) + "\n");
    return payload;
  } catch (error) {
    return { error: error.message };
  }
}

export function apply(ctx, config = {}) {
  const intervalMs = Number(config.intervalMs ?? 60_000);
  const runOnStart = config.runOnStart !== false;
  let registryStamp = "";
  let timer;
  let startupTimer;
  let disposed = false;
  let started = false;

  const stamp = () => {
    try {
      const stat = fs.statSync(REGISTRY);
      return `${stat.mtimeMs}:${stat.size}`;
    } catch { return "none"; }
  };

  const tick = (reason) => {
    if (disposed) return;
    try {
      const repair = ensureIg5();
      if (repair.repaired.length > 0) log(`self-heal: ${repair.repaired.join(", ")}`);
      if (repair.missing) log("self-heal: IG5 全局副本或 profile 缺失，跳过");
      const result = runSync(reason);
      registryStamp = stamp();
      writeStatus({ lastReason: reason, lastResult: result });
    } catch (error) {
      log(`tick(${reason}): ${error.stack || error.message}`);
    }
  };

  ctx.effect(() => {
    log(`apply: 工作区插件引导启动 intervalMs=${intervalMs} pid=${process.pid} build=${BUILD}`);
    try {
      if (fs.existsSync(RESTART_FLAG)) {
        const pending = readJson(RESTART_FLAG);
        log(`code: 新代码已加载（v${pending?.version ?? "?"} ${String(pending?.commit ?? "").slice(0, 12)}，标记于 ${pending?.at ?? "?"}）`);
        fs.unlinkSync(RESTART_FLAG);
      }
    } catch { /* flag handling must not block startup */ }
    ensureIg5();

    if (runOnStart) startupTimer = setTimeout(() => tick("startup"), 3_000).unref?.();

    timer = setInterval(() => {
      const current = stamp();
      if (current !== registryStamp) tick("registry-changed");
    }, intervalMs);
    timer.unref?.();

    return () => {
      disposed = true;
      if (timer) clearInterval(timer);
      if (startupTimer) clearTimeout(startupTimer);
      log("dispose: 工作区插件引导停止");
    };
  }, "workspace-bootstrap: watcher");

  let toolDispose;
  try {
    ctx.inject(["tools"], (subCtx) => {
      if (!subCtx.tools || typeof subCtx.tools.register !== "function") {
        log("tool: tools 服务不可用，workspace_sync 未注册");
        return;
      }
      toolDispose = subCtx.tools.register({
        name: "workspace_sync",
        description:
          "工作区插件引导：查看/执行把 profile 本地插件（IG5、craft-anything、binary-tools、rea-mcp…）镜像到所有已注册工作区与 DS Bot 工作区。action=status 只读；action=sync 立即同步；action=verify 只校验。",
        parameters: {
          type: "object",
          properties: { action: { type: "string", enum: ["status", "sync", "verify"] } },
          required: ["action"],
          additionalProperties: false,
        },
        output: {
          schema: { type: "object", additionalProperties: true },
          render: (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 1) }],
        },
        async execute(args = {}) {
          const action = args.action ?? "status";
          const repair = ensureIg5();
          if (action === "status") {
            return { action, workspaces: linkState(), repaired: repair.repaired, status: readJson(STATUS_FILE) ?? null };
          }
          const scriptArgs = action === "verify" ? [SYNC_SCRIPT, "--verify"] : [SYNC_SCRIPT];
          const result = spawnSync(process.execPath, scriptArgs, { encoding: "utf8", timeout: 120_000 });
          const payload = {
            action,
            ok: result.status === 0,
            repaired: repair.repaired,
            stdoutTail: `${result.stdout ?? ""}`.trim().split("\n").filter(Boolean).slice(-12),
            stderr: `${result.stderr ?? ""}`.slice(0, 500) || null,
            workspaces: linkState(),
          };
          log(`tool workspace_sync action=${action} ok=${payload.ok}`);
          writeStatus({ lastReason: `tool:${action}`, lastResult: { ok: payload.ok, status: result.status } });
          return payload;
        },
      });
      if (typeof toolDispose === "function") log("tool: workspace_sync 已注册");
      else log("tool: register 返回非函数");
    });
  } catch (error) {
    log(`tool: 注册失败（引导插件继续运行）：${error && error.stack ? error.stack.split("\n")[0] : error}`);
  }

  if (!started) {
    started = true;
    log(`apply: 已挂载（${workspaces().length} 个工作区）`);
  }
}
