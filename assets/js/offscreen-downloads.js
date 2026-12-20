import {fetchBytes, errorData} from './network.js';
import {detectImageMime} from './offscreen-manager.js';

const PAUSE_HANDSHAKE_TIMEOUT_MS = 5000;
const AUDIO_EXTS = new Set(['m4a', 'mp3', 'aac', 'ogg', 'opus', 'wav', 'flac']);

function normalizeReadyOutput(task, rawOutput = {}) {
  const output = {...rawOutput};
  const requested = String(task?.outputFormat || '').toLowerCase().trim();
  const currentExt = String(output.outputExtension || output.format || task?.format || '').toLowerCase().trim();
  if (requested === 'ts') {
    output.format = 'ts';
    output.outputExtension = 'ts';
  } else if (requested === 'webm') {
    output.format = 'webm';
    output.outputExtension = 'webm';
  } else if (requested === 'audio') {
    const taskFmt = String(task?.format || '').toLowerCase().trim();
    const audioExt = AUDIO_EXTS.has(currentExt)
      ? currentExt
      : AUDIO_EXTS.has(taskFmt)
        ? taskFmt
        : (currentExt && currentExt !== 'm3u8' ? currentExt : 'm4a');
    output.format = audioExt;
    output.outputExtension = audioExt;
  }
  return output;
}

// Only this document owns transfer workers. The UI can close and the background
// coordinator can restart without terminating a transfer or duplicating it.
export function installOffscreenDownloads({onRunsChange, pauseTimeoutMs = PAUSE_HANDSHAKE_TIMEOUT_MS} = {}) {
  const runs = new Map(), fetches = new Map();
  const send = message => chrome.runtime.sendMessage(message).catch(() => {});

  function flushPauseWaiters(run) {
    if (!run?.pauseWaiters?.length) return;
    const waiters = run.pauseWaiters.splice(0);
    for (const wake of waiters) wake();
  }

  function cleanupWorker(run) {
    if (!run) return Promise.resolve();
    const worker = run.worker;
    if (worker) {
      run.worker = null;
      try { worker.onmessage = null; } catch {}
      try { worker.onerror = null; } catch {}
      try { worker.terminate(); } catch {}
    }
    flushPauseWaiters(run);
    const ruleIds = [...run.ruleIds];
    run.ruleIds.clear();
    if (!ruleIds.length) return run.cleanupPromise || Promise.resolve();
    const release = Promise.all(ruleIds.map(id => send({type: 'mf-header-release', id}))).then(() => {});
    run.cleanupPromise = run.cleanupPromise ? run.cleanupPromise.then(() => release, () => release) : release;
    return run.cleanupPromise;
  }

  async function drop(taskId) {
    const run = runs.get(taskId);
    if (!run) return;
    if (run.worker && !run.ready && !run.error && run.state !== 'ready' && run.state !== 'error') {
      await new Promise(resolve => {
        let settled = false;
        let timer;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        timer = setTimeout(finish, pauseTimeoutMs);
        run.pauseWaiters.push(finish);
        try {
          run.worker?.postMessage?.({command: 'pause'});
        } catch {
          finish();
        }
      });
    }
    await cleanupWorker(run);
    if (runs.get(taskId) === run) {
      runs.delete(taskId);
      onRunsChange?.(runs.size);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    if (message.type === 'mf-offscreen-command') {
      const {command, task, taskId, runId} = message;
      if (command === 'snapshot') {
        respond({
          ok: true,
          runs: [...runs.values()].map(({worker, pauseWaiters, cleanupPromise, ...run}) => ({
            ...run,
            ruleIds: [...run.ruleIds]
          }))
        });
        return false;
      }
      if (command === 'drop') {
        drop(taskId).then(() => respond({ok: true}), error => respond({ok: false, error: errorData(error)}));
        return true;
      }
      if (command === 'start') {
        const existing = runs.get(task.id);
        if (existing) {
          respond({
            ok: existing.runId === runId,
            runId: existing.runId,
            error: existing.runId === runId ? undefined : {message: 'A transfer already owns this task'}
          });
          return false;
        }
        const worker = new Worker(new URL('./download-worker.js', import.meta.url), {type: 'module'});
        const run = {
          taskId: task.id,
          runId,
          task,
          state: 'running',
          ready: false,
          bytes: task.cachedBytes || 0,
          progress: {},
          ruleIds: new Set(),
          pauseWaiters: [],
          cleanupPromise: null,
          worker
        };
        runs.set(task.id, run);
        onRunsChange?.(runs.size);
        worker.onmessage = async ({data}) => {
          if (data.rpc) {
            try {
              let response;
              for (let attempt = 0; attempt < 4; attempt++) {
                try {
                  response = await chrome.runtime.sendMessage({type: 'mf-run-rpc', taskId: task.id, runId, method: data.method, params: data.params});
                  if (!response) throw Error('Download coordinator unavailable');
                  break;
                } catch (error) {
                  if (attempt === 3 || !/closed|context|channel|receiv|coordinator unavailable/i.test(error.message)) {
                    throw Object.assign(error, {code: 'NETWORK'});
                  }
                  await new Promise(resolve => setTimeout(resolve, 250 * 2 ** attempt));
                }
              }
              if (!response?.success) throw Object.assign(Error(response?.error || 'Download coordinator unavailable'), response?.detail);
              if (data.method === 'headers' && response.result) {
                if (run.worker) run.ruleIds.add(response.result);
                else send({type: 'mf-header-release', id: response.result});
              }
              if (data.method === 'release-headers') run.ruleIds.delete(data.params.id);
              run.worker?.postMessage?.({reply: true, id: data.id, result: response.result});
            } catch (error) {
              run.worker?.postMessage?.({reply: true, id: data.id, error: errorData(error)});
            }
            return;
          }
          if (data.event === 'paused') {
            run.state = 'paused';
            flushPauseWaiters(run);
            return;
          }
          if (data.event === 'source') Object.assign(run.task, data.source);
          if (data.event === 'progress') {
            Object.assign(run.progress, data.data);
            run.bytes = data.data.bytesReceived ?? run.bytes;
          }
          if (data.event === 'ready') {
            const output = normalizeReadyOutput(run.task, data.output);
            run.state = 'ready';
            run.ready = true;
            run.output = output;
            cleanupWorker(run);
            send({type: 'mf-run-event', taskId: task.id, runId, ...data, output});
            return;
          }
          if (data.event === 'error') {
            run.state = 'error';
            run.error = data.error;
            cleanupWorker(run);
          }
          send({type: 'mf-run-event', taskId: task.id, runId, ...data});
        };
        worker.onerror = event => {
          run.state = 'error';
          run.error = {message: event.message || 'The transfer worker stopped unexpectedly', code: 'WORKER'};
          cleanupWorker(run);
          send({type: 'mf-run-event', taskId: task.id, runId, event: 'error', error: run.error});
        };
        worker.postMessage({command: 'start', task});
        respond({ok: true, runId});
        return false;
      }
    }
    if (message.type === 'mf-fetch-cancel') {
      fetches.get(message.id)?.abort();
      respond({ok: true});
      return false;
    }
    if (message.type === 'mf-fetch-resource') {
      const controller = new AbortController();
      fetches.set(message.id, controller);
      (async () => {
        let ruleId;
        try {
          const headers = new Headers(message.headers || {});
          try {
            const rule = await chrome.runtime.sendMessage({type: 'mf-header-add', url: message.url, headers: message.headers});
            if (rule?.success) {
              ruleId = rule.result;
            } else if (!message.image) {
              throw Error(rule?.error || 'Cannot prepare request headers');
            }
          } catch (error) {
            if (!message.image || controller.signal.aborted) throw error;
          }
          for (const key of ['Origin', 'Referer', 'Cookie']) headers.delete(key);
          if (!message.image) {
            const result = await fetchBytes(message.url, {headers, signal: controller.signal, maxBytes: 16 * 1024 * 1024});
            return {ok: true, text: new TextDecoder().decode(result.data)};
          }
          const options = {headers, signal: controller.signal, maxBytes: 5 * 1024 * 1024, timeout: 12000, cache: 'force-cache'};
          let result;
          try {
            result = await fetchBytes(message.url, {...options, credentials: 'omit'});
          } catch (error) {
            if (error?.status !== 401 && error?.status !== 403) throw error;
            result = await fetchBytes(message.url, {...options, credentials: 'include'});
          }
          const mime = detectImageMime(result.data, result.headers.get('Content-Type'));
          if (!mime) throw Error('The thumbnail URL did not return an image');
          let binary = '';
          for (let i = 0; i < result.data.length; i += 8192) binary += String.fromCharCode(...result.data.subarray(i, i + 8192));
          return {ok: true, dataUrl: `data:${mime};base64,${btoa(binary)}`};
        } finally {
          fetches.delete(message.id);
          if (ruleId) await send({type: 'mf-header-release', id: ruleId});
        }
      })().then(respond, error => respond({ok: false, error: errorData(error)}));
      return true;
    }
    return false;
  });

  return {
    activeCount: () => runs.size,
    activeFetchCount: () => fetches.size,
    drop
  };
}
