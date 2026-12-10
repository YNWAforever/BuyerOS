export class LiveError extends Error {
  constructor(message: string, readonly code: string, readonly status: number, readonly requestId: string, readonly retryable: boolean, readonly retryAfter?: string) {
    super(message);
  }
}

/** User-action guidance; do not expose raw server detail or retry writes blindly. */
export function describeLiveError(error: unknown): string {
  if (!(error instanceof LiveError)) return 'Request failed. Try again after checking the connection.';
  const guidance = error.status === 401 ? 'Sign in again to continue.'
    : error.status === 0 && error.code === 'REQUEST_TIMEOUT' ? 'The request timed out. Check the connection and retry.'
    : error.status === 412 && error.code === 'UNKNOWN_ERROR' ? 'The server response did not confirm the save result. Reload and compare saved data before trying again.'
    : error.status === 412 ? 'Refresh and compare the latest version before retrying.'
    : error.status === 409 ? 'Review the conflict and start a new action if the payload changed.'
    : error.status === 403 ? 'You do not have permission for this action.'
    : error.status === 404 ? 'The selected item was not found in this workspace.'
    : error.status === 429 || error.status >= 500 || error.retryable ? 'Service temporarily unavailable. Retry after checking the status.'
    : 'Review the entered values and try again.';
  return error.requestId ? `${guidance} Request ID: ${error.requestId}` : guidance;
}

/** A request was aborted because the scope changed. Normal, never an error state. */
export class LiveCancelled extends Error {}

function guardRequest(signal?: AbortSignal | null): void {
  if (signal?.aborted) throw new LiveCancelled('cancelled');
}

/** One deadline covers fetch, auth recovery and body consumption, even if abort is ignored. */
async function withinRequestLifetime<T>(parent: AbortSignal | undefined, timeoutMs: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  guardRequest(parent);
  const own = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    cancel = () => {
      const error = new LiveCancelled('cancelled');
      reject(error); own.abort(error);
    };
    parent?.addEventListener('abort', cancel, {once: true});
    timer = setTimeout(() => {
      const error = new LiveError('request deadline exceeded', 'REQUEST_TIMEOUT', 0, '', true);
      // Settle before aborting: transport AbortError must not turn a timeout into silent cancellation.
      reject(error); own.abort(error);
    }, timeoutMs);
  });
  try {
    const value = await Promise.race([run(own.signal), stopped]);
    guardRequest(own.signal);
    return value;
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', cancel);
  }
}

export interface AccessDenied {scope: string; workspace: string;}

export interface LiveRequest {
  path: string;
  method?: string;
  token?: string;
  scope: string;
  signal?: AbortSignal;
  body?: unknown;
  formData?: FormData;
  rawBody?: Uint8Array<ArrayBuffer>;
  chunkSha256?: string;
  idempotencyKey?: string;
  ifMatch?: string;
  /** Optional flag-gated endpoint: a missing route is local unavailability, not lost workspace access. */
  missingIsUnavailable?: boolean;
}

async function bodyOf(response: {json: () => Promise<unknown>}): Promise<Record<string, unknown>> {
  try {
    const parsed = await response.json();
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * The API base URL is resolved server-side and threaded down through `DataModeProvider`. Without it
 * a live read would be sent to the app's own origin (`fetch(path)`) instead of the API. The default
 * `''` keeps the path used as-is for callers that pass no base URL.
 */
export interface AuthRecovery {
  refresh(token: string, scope: string): Promise<string>;
  isCurrent(scope: string): boolean;
  onUnauthorized?(): void;
}
export function createLiveClient(fetchImpl: typeof fetch = fetch, baseUrl = '', recovery?: AuthRecovery) {
  const root = baseUrl.replace(/\/$/, '');
  const accessListeners = new Set<(event: AccessDenied, path:string) => void>();
  let authRecovery = recovery;
  async function send(path: string, init: RequestInit, token: string | undefined, scope: string, mayRetry: boolean, retryBody?: FormData) {
    guardRequest(init.signal);
    const first = await fetchImpl(`${root}${path}`, init);
    guardRequest(init.signal);
    const current = authRecovery;
    if (first.status !== 401 || !token || !current) return first;
    const guard = () => {if (init.signal?.aborted || !current.isCurrent(scope)) throw new LiveCancelled('scope changed');};
    guard();
    if (!mayRetry) {current.onUnauthorized?.(); return first;}
    let renewed: string;
    try {renewed = await current.refresh(token, scope);}
    catch {guard(); current.onUnauthorized?.(); return first;}
    guard();
    const retry = await fetchImpl(`${root}${path}`, {...init,body:retryBody??init.body, headers: {...init.headers, Authorization: `Bearer ${renewed}`}});
    guard();
    if (retry.status === 401) current.onUnauthorized?.();
    return retry;
  }
  function notifyAccessDenied(path: string, scope: string, status: number, signal?: AbortSignal) {
    const workspace = path.match(/^\/v1\/workspaces\/([^/?]+)(?:[/?]|$)/)?.[1];
    if (!workspace || signal?.aborted || ![403, 404].includes(status)) return;
    for (const listener of accessListeners) listener({workspace, scope}, path);
  }
  return {
    async downloadContent({path,token,scope,signal:parent}:Pick<LiveRequest,'path'|'token'|'scope'|'signal'>):Promise<Blob>{
      return withinRequestLifetime(parent,30_000,async signal=>{
        const response=await send(path,{method:'GET',headers:{Accept:'application/pdf, text/markdown, text/plain',...(token?{Authorization:`Bearer ${token}`}:{})},signal},token,scope,true);
        if(!response.ok){const error=await bodyOf(response);guardRequest(signal);notifyAccessDenied(path,scope,response.status,signal);throw new LiveError(typeof error.message==='string'?error.message:'Export unavailable',typeof error.code==='string'?error.code:'UNKNOWN_ERROR',response.status,'',false);}
        const type=response.headers.get('Content-Type')?.split(';')[0]??'';
        if(!['application/pdf','text/markdown','text/plain'].includes(type))throw new LiveError('Invalid export','INVALID_CONTENT',response.status,'',false);
        if(Number(response.headers.get('Content-Length'))>10_000_000)throw new LiveError('Export too large','INVALID_CONTENT',response.status,'',false);
        const blob=await response.blob();guardRequest(signal);if(blob.size>10_000_000)throw new LiveError('Export too large','INVALID_CONTENT',response.status,'',false);return blob;
      });
    },
    setAuthRecovery(value: AuthRecovery | undefined) {authRecovery = value;},
    subscribeAccessDenied(listener: (event: AccessDenied, path:string) => void): () => void {
      accessListeners.add(listener);
      return () => {accessListeners.delete(listener);};
    },
    async requestContent({path, token, scope, signal: parent}: Pick<LiveRequest,'path'|'token'|'scope'|'signal'>): Promise<{text:string;contentType:string}> {
      return withinRequestLifetime(parent, 30_000, async signal => {
        let response: Awaited<ReturnType<typeof fetch>>;
        try {
          response = await send(path, {method:'GET',
            headers:{Accept:'text/csv, text/plain',...(token?{Authorization:`Bearer ${token}`}:{})}, signal}, token, scope, true);
        } catch (err) {
          if (err instanceof LiveCancelled) throw err;
          if (err instanceof Error && err.name === 'AbortError') throw new LiveCancelled('cancelled');
          throw new LiveError('request failed','NETWORK_ERROR',0,'',true);
        }
        if (!response.ok) {
          const errorBody = await bodyOf(response as unknown as {json: () => Promise<unknown>});
          guardRequest(signal);
          notifyAccessDenied(path, scope, response.status, signal);
          throw new LiveError(typeof errorBody.message==='string'?errorBody.message:'request failed',
            typeof errorBody.code==='string'?errorBody.code:'UNKNOWN_ERROR', response.status,
            typeof errorBody.request_id==='string'?errorBody.request_id:response.headers.get('X-Request-ID')||'',
            errorBody.retryable===true);
        }
        const contentType=response.headers.get('Content-Type')||'';
        if (!contentType.startsWith('text/csv')&&!contentType.startsWith('text/plain'))
          throw new LiveError('Invalid export content','INVALID_CONTENT',response.status,
            response.headers.get('X-Request-ID')||'',false);
        const text=await response.text();
        guardRequest(signal);
        if (new TextEncoder().encode(text).byteLength>1_000_000)
          throw new LiveError('Export exceeds client size limit','INVALID_CONTENT',response.status,
            response.headers.get('X-Request-ID')||'',false);
        return {text,contentType};
      });
    },
    async request<T>({path, method = 'GET', token, scope, signal: parent, body, formData, rawBody, chunkSha256, idempotencyKey, ifMatch, missingIsUnavailable=false}: LiveRequest): Promise<T> {
      const readOnly = ['GET','HEAD','OPTIONS'].includes(method.toUpperCase());
      // Mutations may use the API's 90-second execution budget. A timeout never replays them.
      return withinRequestLifetime(parent, readOnly ? 30_000 : 120_000, async signal => {
        const headers: Record<string, string> = {Accept: 'application/json'};
        if (token) headers.Authorization = `Bearer ${token}`;
        if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
        // Carry the domain precondition past hosting response validators. The API
        // restores If-Match before its unchanged version/idempotency checks run.
        if (ifMatch) headers['X-BuyerOS-If-Match'] = ifMatch;
        if ([body,formData,rawBody].filter(value=>value!==undefined).length>1) throw new LiveError('ambiguous request body', 'INVALID_REQUEST', 0, '', false);
        let payload: string | FormData | Uint8Array<ArrayBuffer> | undefined=formData;
        if(rawBody!==undefined){
          if(!chunkSha256||rawBody.byteLength<1||rawBody.byteLength>2097152)throw new LiveError('invalid chunk','INVALID_REQUEST',0,'',false);
          headers['Content-Type']='application/octet-stream';headers['X-Chunk-Sha256']=chunkSha256;
          payload=new Uint8Array(rawBody);
        }
        let retryBody:FormData|undefined;
        if (formData) {const frozen = new FormData(); for (const [key, value] of formData.entries()) frozen.append(key, value); retryBody = frozen;}
        if (body !== undefined) {
          headers['Content-Type'] = 'application/json';
          payload = JSON.stringify(body);
        }
        let response: Awaited<ReturnType<typeof fetch>>;
        try {
          response = await send(path, {method, headers, signal, body: payload}, token, scope, readOnly || !!idempotencyKey, retryBody);
        } catch (err) {
          if (err instanceof LiveCancelled) throw err;
          if (err instanceof Error && err.name === 'AbortError') throw new LiveCancelled('cancelled');
          throw new LiveError('request failed', 'NETWORK_ERROR', 0, '', true);
        }
        if (!response.ok) {
          const errorBody = await bodyOf(response as unknown as {json: () => Promise<unknown>});
          guardRequest(signal);
          const code = typeof errorBody.code === 'string' ? errorBody.code : 'UNKNOWN_ERROR';
          const message = typeof errorBody.message === 'string' ? errorBody.message : 'request failed';
          const headerId = response.headers?.get('X-Request-ID') || '';
          const requestId = typeof errorBody.request_id === 'string' ? errorBody.request_id : headerId;
          // Only the API's generic HTTP route miss is optional. Membership 404s
          // ("workspace not found") must still recheck access and clear stale context.
          const missingRoute=missingIsUnavailable&&response.status===404&&code==='NOT_FOUND'&&errorBody.message==='request failed';
          if(!missingRoute)notifyAccessDenied(path, scope, response.status, signal);
          throw new LiveError(message, code, response.status, requestId, errorBody.retryable === true, response.headers?.get('Retry-After') || undefined);
        }
        if (response.status === 204) return undefined as T;
        const responseBody = await bodyOf(response as unknown as {json: () => Promise<unknown>});
        guardRequest(signal);
        if (responseBody.data_mode !== 'live' || typeof responseBody.request_id !== 'string' || !Object.hasOwn(responseBody, 'data')) {
          throw new LiveError('Invalid live response', 'INVALID_ENVELOPE', response.status, response.headers?.get('X-Request-ID') || '', false);
        }
        return responseBody.data as T;
      });
    },
  };
}

export type LiveClient = ReturnType<typeof createLiveClient>;
