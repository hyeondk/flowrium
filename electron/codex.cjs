const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const { randomUUID } = require("node:crypto");
const { getHeapStatistics } = require("node:v8");
const MAX_PROTOCOL_FRAME_BYTES = 128 * 1024 * 1024;

async function isFile(file) {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}
async function resolveCodex(configured, options = {}) {
  if (configured && !(await isFile(configured)))
    throw Object.assign(new Error("지정한 Codex 실행 파일을 찾지 못했습니다. 설정에서 경로를 확인해 주세요."),
      {code:"CODEX_EXECUTABLE_MISSING"});
  const platform = options.platform || process.platform;
  const resources = options.resourcesPath || process.resourcesPath || "";
  const nativeName = platform === "win32" ? "codex.exe" : "codex";
  const candidates = [];
  if (configured) candidates.push(configured);
  if (resources) candidates.push(path.join(resources, "codex", nativeName));
  try {
    const architecture = options.arch || process.arch;
    const triple = {
      "darwin-arm64": "aarch64-apple-darwin",
      "win32-x64": "x86_64-pc-windows-msvc",
      "win32-arm64": "aarch64-pc-windows-msvc",
      "linux-x64": "x86_64-unknown-linux-musl",
      "linux-arm64": "aarch64-unknown-linux-musl",
    }[`${platform}-${architecture}`];
    const packageFile = require.resolve(
      `@openai/codex-${platform}-${architecture}/package.json`,
    );
    const native = path
      .join(
        path.dirname(packageFile),
        "vendor",
        triple || "",
        "bin",
        nativeName,
      )
      .replace(
        `${path.sep}app.asar${path.sep}`,
        `${path.sep}app.asar.unpacked${path.sep}`,
      );
    if (await isFile(native)) candidates.push(native);
  } catch {
    /* Fall back to an installed executable or the npm entry point. */
  }
  if (platform === "darwin")
    candidates.push(
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
    );
  for (const dir of (process.env.PATH || "").split(path.delimiter))
    if (dir)
      candidates.push(path.join(dir, nativeName), path.join(dir, "codex.cmd"));
  candidates.push(path.join(os.homedir(), ".local", "bin", nativeName));
  for (const candidate of candidates) {
    if (!(await isFile(candidate))) continue;
    if (/\.(?:cmd|bat)$/i.test(candidate)) {
      const js = path.join(
        path.dirname(candidate),
        "node_modules",
        "@openai",
        "codex",
        "bin",
        "codex.js",
      );
      if (await isFile(js))
        return {
          command: options.nodePath || process.execPath,
          prefix: [js],
          label: candidate,
          node: true,
        };
      if (configured === candidate)
        throw new Error(
          "명령 실행기 대신 codex.exe 또는 설치 폴더의 codex.js를 지정해 주세요.",
        );
      continue;
    }
    if (/\.[cm]?js$/i.test(candidate))
      return {
        command: options.nodePath || process.execPath,
        prefix: [candidate],
        label: candidate,
        node: true,
      };
    return { command: candidate, prefix: [], label: candidate, node: false };
  }
  // The npm package locates its native executable for the current operating system.
  try {
    const js = require.resolve("@openai/codex/bin/codex.js");
    const unpacked = js.replace(
      `${path.sep}app.asar${path.sep}`,
      `${path.sep}app.asar.unpacked${path.sep}`,
    );
    const target = (await isFile(unpacked)) ? unpacked : js;
    return {
      command: options.nodePath || process.execPath,
      prefix: [target],
      label: "Flowrium 내장 Codex",
      node: true,
    };
  } catch {
    return null;
  }
}

class CodexClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.maxProtocolLineBytes = options.maxProtocolLineBytes ?? MAX_PROTOCOL_FRAME_BYTES;
    if(!Number.isSafeInteger(this.maxProtocolLineBytes)||this.maxProtocolLineBytes<1024*1024||this.maxProtocolLineBytes>MAX_PROTOCOL_FRAME_BYTES)throw Error('Codex 응답 제한은 1MB에서 128MB 사이여야 합니다.');
    this.proc = null;
    this.pending = new Map();
    this.approvals = new Map();
    this.inputs = new Map();
    this.tools = new Map();
    this.counter = 0;
    this.starting = null;
    this.ready = false;
    this.intentionalClose = false;
    this.descriptor = null;
    this.modelCatalog=null;this.modelCatalogFlight=null;this.threadModels=new Map();this.catalogEpoch=0;
  }
  async start(configured) {
    if (this.ready && this.proc) return;
    if (this.starting) return this.starting;
    this.starting = this._start(configured).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }
  async _start(configured) {
    const descriptor =
      this.options.descriptor || (await resolveCodex(configured, this.options));
    if (!descriptor)
      throw Object.assign(new Error("Codex 실행 파일을 찾지 못했습니다. 설정에서 실행 파일 경로를 지정하거나 Codex를 설치해 주세요."),
        {code:"CODEX_EXECUTABLE_MISSING"});
    this.descriptor = descriptor;
    this.intentionalClose = false;
    const env = {
      ...process.env,
      ...(descriptor.node ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    };
    delete env.OPENAI_API_KEY;
    delete env.CODEX_API_KEY;
    delete env.OPENAI_BASE_URL;
    const proc = (this.options.spawn || spawn)(
      descriptor.command,
      [...descriptor.prefix, "app-server", "-c", 'model_provider="openai"', "-c", "features.default_mode_request_user_input=true", "-c", "thread_unload_delay_secs=0",...Object.entries(this.options.configOverrides||{}).flatMap(([key,value])=>["-c",key+"="+JSON.stringify(value)])],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false, env },
    );
    this.proc = proc;
    let parts = [], size = 0, skipping = false;
    proc.stdout.on("data", (chunk) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      for (let start = 0; start < bytes.length && this.proc === proc;) {
        const end = bytes.indexOf(0x0a, start);
        const fragment = bytes.subarray(start, end < 0 ? bytes.length : end);
        if (!skipping) {
          if (fragment.length) parts.push(fragment);
          size += fragment.length;
          // Large history replies allocate a decoded string and a parsed object at the same time.
          const heapConstrained=end>=0&&size>=1024*1024&&
            size*8+32*1024*1024>getHeapStatistics().total_available_size;
          if (size > this.maxProtocolLineBytes || heapConstrained) {
            // Native replies start with their numeric request id and result/error.
            // An oversized reply can be drained up to its newline independently.
            // Never treat an approval request or notification as a disposable reply.
            const header = Buffer.concat(parts, 512).toString("latin1");
            const match = /^\s*\{\s*(?:"jsonrpc"\s*:\s*"2\.0"\s*,\s*)?"id"\s*:\s*(\d+)\s*,\s*"(?:result|error)"\s*:/.exec(header);
            const limitMiB = this.maxProtocolLineBytes / (1024 * 1024);
            const message=heapConstrained?'앱의 사용 가능한 메모리가 부족하여 큰 Codex 응답을 한 번에 읽을 수 없습니다.':`Codex 응답 한 건이 수신 한도(${limitMiB}MiB)를 초과했습니다.`;
            const error = Object.assign(new Error(message), {code:"PROTOCOL_FRAME_TOO_LARGE",heapConstrained});
            parts = [];
            size = 0;
            if (!match || !Number.isSafeInteger(Number(match[1]))) {
              error.message += " 요청이나 알림의 내용을 확인할 수 없어 이 연결을 종료했습니다.";
              this.proc = null;
              this._fail(error);
              proc.kill();
              return;
            }
            const id = Number(match[1]);
            const pending = this.pending.get(id);
            if (pending) {
              clearTimeout(pending.timer);
              this.pending.delete(id);
              pending.reject(Object.assign(error, {connectionPreserved:true}));
            }
            skipping = true;
          }
        }
        if (end < 0) break;
        if (!skipping && size) {
          const frame = parts.length === 1 ? parts[0] : Buffer.concat(parts, size);
          try { this._message(JSON.parse(frame.toString("utf8"))); }
          catch { /* Ignore non-protocol startup output. */ }
        }
        parts = [];
        size = 0;
        skipping = false;
        start = end + 1;
      }
    });
    // Drain diagnostics without persisting credentials or verbose logs.
    proc.stderr.on("data", () => {});
    proc.stdin.on("error", () => {});
    proc.once("error", (error) => {
      if (this.proc === proc)
        this._fail(Object.assign(new Error("Codex를 실행하지 못했습니다."), {code:"CODEX_START",cause:error}));
    });
    proc.once("exit", (code, signal) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.ready = false;
      this._fail(
        new Error(
          this.intentionalClose
            ? "Codex 연결을 종료했습니다."
            : `Codex 연결이 종료됐습니다. 종료 상태 (${code ?? signal ?? "알 수 없음"})`,
        ),
      );
    });
    try {
      await this.request("initialize", {
        clientInfo: { name: "flowrium", title: "Flowrium", version: require("../package.json").version },
        capabilities: {experimentalApi:true},
      });
      this.notify("initialized");
      this.ready = true;
    } catch (error) {
      proc.kill();
      throw error;
    }
  }
  _fail(error) {
    this.ready = false;
    this.clearModelCatalog();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.approvals.clear();
    this.inputs.clear();
    this.tools.clear();
    this.emit("disconnect", error);
  }
  _write(message) {
    if (!this.proc || this.proc.stdin.destroyed || !this.proc.stdin.writable)
      throw new Error("Codex 연결이 없습니다. 다시 연결해 주세요.");
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }
  request(method, params = {}, timeout = 30_000) {
    if(method==='turn/start')return this.normalizedTurn(params,timeout);
    if(method==='model/list'&&!params.cursor){
      const owner=this.options.queueOwner?.()??'local',epoch=this.catalogEpoch;
      if(this.modelCatalogFlight?.owner===owner)return this.modelCatalogFlight.promise;
      const flight={owner,promise:null};
      flight.promise=this.readModelPages(params,timeout).then(result=>{
        if(epoch===this.catalogEpoch&&owner===(this.options.queueOwner?.()??'local'))
          this.modelCatalog={owner,at:Date.now(),data:result.data};
        return result;
      }).finally(()=>{if(this.modelCatalogFlight===flight)this.modelCatalogFlight=null});
      this.modelCatalogFlight=flight;return flight.promise;
    }
    const result=this.rawRequest(method,params,timeout);
    if(['thread/start','thread/resume','thread/fork'].includes(method))return result.then(value=>{const id=value?.thread?.id||params.threadId,model=value?.model||params.model;if(id&&model)this.threadModels.set(id,model);return value});
    if(method==='account/logout')return result.then(value=>{this.clearModelCatalog();return value});
    return result;
  }
  async readModelPages(params,timeout) {
    const data=[], cursors=new Set();
    let cursor;
    do {
      const page=await this.rawRequest('model/list',{...params,...(cursor && {cursor})},timeout);
      if(!Array.isArray(page.data))throw Error('Codex 모델 목록을 확인하지 못했습니다.');
      data.push(...page.data);
      cursor=page.nextCursor;
      if(cursor && (typeof cursor!=='string' || cursors.has(cursor)))throw Error('Codex 모델 목록의 다음 페이지를 확인하지 못했습니다.');
      if(cursor)cursors.add(cursor);
    } while(cursor);
    return {data,nextCursor:null};
  }
  clearModelCatalog(){this.catalogEpoch++;this.modelCatalog=null;this.modelCatalogFlight=null;this.threadModels.clear();}
  async prepareAnalysisCatalog(source) {
    const owner = this.options.queueOwner?.() ?? 'local';
    const epoch = this.catalogEpoch;
    const cached = source?.modelCatalog;
    if (cached && cached.owner === owner && Date.now() - cached.at <= 300000) {
      this.modelCatalog = cached;
      return;
    }
    try {
      await this.request('model/list', {limit:100, includeHidden:false}, 5000);
    } catch {
      // 이 클라이언트는 한 번만 쓴다. 조회가 실패하면 지원 강도의 결정은 서버에 맡긴다.
      if (epoch === this.catalogEpoch && owner === (this.options.queueOwner?.() ?? 'local')) {
        this.modelCatalog = {owner, at:Date.now(), data:[]};
      }
    }
  }
  async normalizedTurn(params,timeout){
    const epoch=this.catalogEpoch,owner=this.options.queueOwner?.()??'local',current=this.options.captureTurnGuard?.(params)||(()=>true);
    if(this.options.canRun?.()===false||!current())throw Error('계정이나 작업 상태가 바뀌었습니다.');
    if(!this.modelCatalog||this.modelCatalog.owner!==owner||Date.now()-this.modelCatalog.at>300000)await this.request('model/list',{limit:100,includeHidden:false},Math.min(timeout,5000)).catch(()=>{if(this.modelCatalog?.owner===owner)this.modelCatalog=null;});
    if(epoch!==this.catalogEpoch||owner!==(this.options.queueOwner?.()??'local')||this.options.canRun?.()===false||!current())throw Error('계정이나 연결 상태가 바뀌었습니다. 다시 요청해 주세요.');
    const catalog=this.modelCatalog?.owner===owner?this.modelCatalog.data:undefined;
    const defaultModel=params.model===null?catalog?.find(row=>row?.isDefault):undefined;
    const selected=params.model===null?defaultModel?.model||defaultModel?.id:params.model;
    const model=selected||this.threadModels.get(params.threadId),effort=require('./model-effort.cjs').supportedEffort(params.effort,model,catalog),next={...params};
    if(selected)next.model=selected;else delete next.model;
    if(effort===undefined)delete next.effort;else next.effort=effort;
    if (params.serviceTierForTurn) {
      const entry = model ? catalog?.find(row=>row?.model===model || row?.id===model) : catalog?.find(row=>row?.isDefault);
      next.serviceTierForTurn = require('./model-speed.cjs').supportedTier(params.serviceTierForTurn, entry);
    }
    return this.rawRequest('turn/start',next,timeout).then(result=>{if(selected&&params.threadId)this.threadModels.set(params.threadId,selected);return result});
  }
  rawRequest(method, params = {}, timeout = 30_000) {
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const error = new Error(`Codex 요청 시간이 초과됐습니다. (${method})`);
        error.code = "RPC_TIMEOUT";
        reject(error);
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this._write({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  notify(method, params = {}) {
    this._write({ method, params });
  }
  _message(message) {
    if (!message || typeof message !== "object") return;
    if ("id" in message && !message.method) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        const error = new Error(
          `Codex 요청을 처리하지 못했습니다. ${message.error.message || "알 수 없는 오류"}`,
        );
        error.rpcCode = message.error.code;
        error.rpcMessage = message.error.message;
        error.codexErrorInfo = message.error.data?.codexErrorInfo;
        pending.reject(error);
      } else pending.resolve(message.result || {});
      return;
    }
    if (message.method && "id" in message) {
      if(message.method === "item/tool/call") {
        const requestId=randomUUID(); this.tools.set(requestId,message);
        this.emit("tool",{requestId,params:message.params||{}});return;
      }
      if (message.method === "item/tool/requestUserInput") {
        let params;
        try { params = require("./input-request.cjs").questionParams(message.params); }
        catch (error) { this._write({ id:message.id,error:{code:-32602,message:error.message} }); return; }
        const requestId = randomUUID();
        this.inputs.set(requestId,{ id:message.id,params });
        this.emit("input", { requestId, params });
        return;
      }
      const supported = [
        "item/commandExecution/requestApproval",
        "item/fileChange/requestApproval",
        "item/permissions/requestApproval",
        "execCommandApproval",
        "applyPatchApproval",
      ];
      if (!supported.includes(message.method)) {
        this._write({
          id: message.id,
          error: {
            code: -32601,
            message: "이 입력 방식은 Flowrium에서 지원하지 않습니다.",
          },
        });
        this.emit("unsupported", message);
        return;
      }
      const requestId = randomUUID();
      this.approvals.set(requestId, message);
      this.emit("approval", {
        requestId,
        method: message.method,
        params: message.params || {},
      });
      return;
    }
    if (message.method) this.emit("notification", message);
  }
  answerTool(requestId,result) {
    const request=this.tools.get(requestId);if(!request)return;
    this.tools.delete(requestId);
    if(this.ready)this._write({id:request.id,result});
  }
  resolveInput(requestId, cancelled = false) {
    const request = this.inputs.get(requestId);
    if (!request) return;
    try {
      if (cancelled && this.ready) this._write({id:request.id,error:{code:-32800,message:"입력 요청이 종료됐습니다."}});
    } finally {
      this.inputs.delete(requestId);
      this.emit("inputResolved",{requestId,threadId:request.params.threadId});
    }
  }
  answerInput(requestId, answers) {
    const request = this.inputs.get(requestId);
    if (!request) throw new Error("이 질문은 이미 종료됐습니다.");
    const result = require("./input-request.cjs").responseFor(request.params.questions,answers);
    this._write({id:request.id,result});
    this.resolveInput(requestId);
  }
  decide(requestId, decision) {
    const request = this.approvals.get(requestId);
    if (!request) throw new Error("이 승인 요청은 이미 종료됐습니다.");
    const accepted = decision === "accept";
    let result = { decision: accepted ? "accept" : "decline" };
    if (request.method === "item/permissions/requestApproval")
      result = {
        permissions: accepted ? request.params?.permissions || {} : {},
        scope: "turn",
      };
    if (
      request.method === "execCommandApproval" ||
      request.method === "applyPatchApproval"
    )
      result = { decision: accepted ? "approved" : "denied" };
    this._write({ id: request.id, result });
    this.approvals.delete(requestId);
  }
  close() {
    this.intentionalClose = true;
    if (this.proc) {
      const proc = this.proc;
      this.proc = null;
      this._fail(new Error("Codex 연결을 종료했습니다."));
      proc.stdin.end();
      const timer = setTimeout(() => {
        if (proc.exitCode === null) proc.kill();
      }, 1500);
      timer.unref();
    }
  }
}
module.exports = { CodexClient, resolveCodex };
